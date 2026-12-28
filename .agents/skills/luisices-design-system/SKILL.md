---
name: luisices-design-system
description: >-
  Use this skill whenever designing, building, reviewing, or refactoring frontend
  UI components, pages, modals, or styles in Luisices. Enforces the Visual Constitution,
  Liquid Glassmorphism, semantic Tailwind tokens, multi-theme compatibility (including
  Deep Ocean, Forest Glow, and Sunset Amber), and component reuse.
---

# Luisices Design System & Visual Constitution Runbook

Guidelines for maintaining visual harmony, luxury craftsmanship, emotional connection, and strict token hygiene across all Luisices interfaces.

**Full Reference Document:** [`design.md`](../../../design.md)
**Semantic Theme Tokens:** [`src/styles/theme.css`](../../../src/styles/theme.css)
**Shared UI Components:** [`src/app/components/ui/`](../../../src/app/components/ui/)

---

## 🏛️ 1. Aesthetic Identity: "Papelaria de Afeto & Luxo Artesanal"

Luisices blends the tactile, warm sensation of fine handmade stationery (cotton paper, gold foil, embossed textures) with the modern fluidity of **Liquid Glassmorphism** (translucent frosted glass, subtle borders, soft ambient lighting).

---

## ✨ Anti-AI-Look: acabamento profissional e identidade própria

**The principle:** no visual change in Luisices may look AI-generated. The result must read as professional, innovative, and unmistakably ours — the generic "AI design" look is a defect, on the same level as a hardcoded hex. Identity is not decoration added at the end; it is the standard every screen is reviewed against.

### Forbidden clichés (zero-tolerance):

- Purple/blue "AI" gradients, or any decorative gradient with no brand intent;
- Grids of identical cards with no visual hierarchy;
- Glass/blur used as generic decoration, without the brand intent defined in §3;
- Emoji as icons — icons are semantic (Lucide) and always paired with text where they carry meaning;
- Generic filler copy that could belong to any product — copy speaks the ateliê's language (§6);
- Ready-made template layouts: default spacing, default rhythm, no point of view.

### Where the craft lives:

- **Typography, carefully set:** Manrope with deliberate weights, sizes, and tracking (bold tight titles, uppercase micro-labels) — never default text styles dropped in without thought;
- **Spacing rhythm:** a consistent, intentional cadence of padding and gaps that gives each screen its breathing pattern;
- **Brand-specific detail:** the tactile world of Papelaria de Afeto — cotton paper, gold foil, embossing, the handmade and the affectionate — translated into specific, ownable details, not stock aesthetics;
- **Micro-interactions with purpose:** motion and feedback that explain state or guide the hand, never animation for animation's sake.

All of it happens **inside** this design system — semantic tokens (§2) and shared primitives (§4). Identity never justifies a hardcoded hex, a one-off component, or an off-system effect.

### Review criterion:

"Cara de IA" is a **veto item** in design review. A reviewer who spots the generic look rejects the delivery and names the concrete spots (which cliché, where). "It follows the tokens" is not enough: the screen must also look like it was made for this ateliê, by someone who knows it.

---

## 🚫 2. The Hardcoded HEX Anti-Pattern (Zero-Tolerance)

Never hardcode raw hexadecimal colors directly in React JSX or Tailwind classes (e.g. `bg-[#fff8f7]`, `text-[#221a1a]`, `dark:bg-[#1f191b]`).

### Why this is forbidden:
`src/styles/theme.css` supports multiple dynamic user themes:
* Light (`default`)
* Dark (`dark`)
* Deep Ocean (`deep-ocean`)
* Forest Glow (`forest-glow`)
* Sunset Amber (`sunset-amber`)

Hardcoded hex classes bypass the CSS variables and cause components to look completely broken when the user switches to themes like Deep Ocean or Forest Glow.

### 🔄 Hex to Semantic Token Translation Table:

> ⚠️ **This table guides NEW design.** Migrating or refactoring an **existing** screen is governed by §2.1 (the Equivalence Rule) first: a row below is only a valid migration for a given use if the rendered result stays identical for that use. Rows marked † have already produced real regressions when applied as blanket migrations.

| Hardcoded Anti-Pattern | Correct Semantic Tailwind Class | Theme Variable |
| :--- | :--- | :--- |
| `bg-[#fff8f7]`, `dark:bg-[#161214]` | `bg-background` † | `var(--background)` |
| `text-[#221a1a]`, `dark:text-[#e8e0e3]` | `text-foreground` † | `var(--foreground)` |
| `text-[#613d3e]`, `text-[#f4b7b9]` | `text-primary` † | `var(--primary)` |
| `bg-[#613d3e]`, `bg-[#f4b7b9]` | `bg-primary text-primary-foreground` † | `var(--primary)` |
| `bg-white/80`, `dark:bg-[#261f22]` | `bg-card` † | `var(--card)` |
| `border-stone-200`, `dark:border-[#ebcdcd]/...` | `border-glass-border` † | `var(--glass-border)` |
| `text-[#504444]` | `text-muted-foreground` | `var(--muted-foreground)` |
| `bg-stone-100`, `dark:bg-[#161214]` | `bg-muted` † | `var(--muted)` |
| `bg-[#10B981]`, `hover:bg-[#059669]` (Success/WhatsApp) | **Dedicated invariant token with the exact hex** (e.g. `--catalog-whatsapp-bg`/`--catalog-whatsapp-hover`) — never a named Tailwind color (§2.1) | Exact value |
| `bg-[#ba1a1a]` | `bg-destructive text-destructive-foreground` | `var(--destructive)` |

**`--store-primary` is NOT `--primary`.** `var(--store-primary)` is the store-configurable color of the public catalog (`businessInfo.primaryColor` / `catalogPrimaryColor`), set at runtime on the catalog and inherited by its dialogs (the cart drawer and the order success modal consume it; the product preview intentionally stays on `--primary`). Never map `text-[var(--store-primary,...)]` / `bg-[var(--store-primary,...)]` to `text-primary` / `bg-primary`: with any custom store color, the migrated surface renders in a different color from the rest of the store. Keep `var(--store-primary)` as-is.

---

## 🎯 2.1 The Equivalence Rule for Migrations (Emenda do Caio, 2026-12-27)

**"Não quero que as cores mudem, que o comportamento mude — precisa ficar intacto."** Any migration, refactor, or token cleanup of an existing screen must preserve the rendered result **per use**, in light **and** dark: same color, same alpha, same gradient, same hover. Equivalence is judged per use, never per token — one token shared by uses whose originals differ is the defect class that cost five review rounds on the design-system stack (Dec/2026).

### Tailwind v4 named colors are NOT the v3 hex values

This repo runs **Tailwind v4 (OKLCH)**. Every named color renders differently from the identically-named v3 hex that older tables (and memory) suggest. Proven in this repo (converted from the installed `tailwindcss/theme.css`):

| Hex (v3 value) | Named class | Tailwind v4 renders |
| :--- | :--- | :--- |
| `#10b981` | `emerald-500` | `#00bc7d` |
| `#059669` | `emerald-600` | `#009966` |
| `#fbbf24` | `amber-400` | `#ffb900` |
| `#fef3c7` | `amber-100` | `#fef3c6` |
| `#92400e` | `amber-800` | `#973c00` |
| `#E1306C` | `pink-600` / `pink-400` | `#e60076` / `#fb64b6` |
| `#e8e0e3` | `stone-200` | `#e7e5e4` |

**Never substitute a hex for a named color (or vice versa) assuming equality.** Either verify the actual v4 value from the installed theme, or use a dedicated token carrying the exact original value.

### Tokens with embedded alpha cannot take a `/N` modifier as a substitute

`--card`, `--muted`, `--popover`, and `--glass-border`, among others (also `--border`, `--input`, `--sidebar-*`), already carry alpha in at least one theme (e.g. `--card` dark = `rgb(31 25 27 / 86%)`, `--muted` dark = 90%, `--glass-border` dark = 18%). Migrating `bg-[#1f191b]/80` to `bg-card/80` stacks the alphas (effective 68.8%, not 80%) and changes the RGB source. Before using a token with a `/N` modifier to replace a solid hex with `/N`, compute the **effective** alpha and RGB in each theme — or use a dedicated solid token and keep the original `N`.

### A fixed color without `dark:` must not gain a dark variant

If the original is a fixed hex/named class with **no** `dark:` variant, it renders the same in both themes. Migrating it to a themed token (`bg-primary`, `text-foreground`, `bg-background`, …) silently invents a dark rendering that never existed. Use a dedicated **invariant** token (defined only in `:root`, with the exact original value) — or restore the original class.

### When the original was already a named class, restoring it literally is correct

Not every surface must end on a semantic token. If the base code used `bg-stone-100 dark:bg-stone-800` and a migration moved it to `bg-muted`, the faithful correction is to restore the literal original classes — named classes render identically on both sides of the migration. Zero-hex hygiene never justifies a different rendered color.

### The zero-hex guardrail is a floor, not a proof

The guardrail `tests/unit/design-system-zero-hex.test.ts` scans color classes in `src/app` (`.ts`/`.tsx`) and allows `var(--token,#hex)` fallbacks. A green guardrail proves only that no hex literal sits in a scanned class — it says nothing about rendered equivalence. Equivalence is proven per use, as above, never by the guardrail.

### Multi-theme note

The equivalence rule governs **existing** rendering, including the public catalog, which is store-themed at runtime (`--store-primary`) and forced to light/dark by `applyCatalogTheme`. New design work follows §2's semantic tokens as before; what §2.1 forbids is changing what an existing screen already renders, in any theme, as a side effect of a cleanup.

---

## 🪟 3. Implementing Liquid Glassmorphism

When creating cards, floating controls, dialogs, or panels:

```tsx
<div className="bg-card/70 backdrop-blur-md border border-glass-border rounded-2xl shadow-sm p-6">
  <h3 className="text-lg font-semibold text-foreground">Título do Card</h3>
  <p className="text-sm text-muted-foreground mt-1">Subtítulo com descrição clara.</p>
</div>
```

* **Border radius:** Always use organic rounded corners (`rounded-xl`, `rounded-2xl`, `rounded-3xl`, `rounded-full`). Never use `rounded-none`.
* **Shadows:** Soft ambient drop shadows (`shadow-sm`, `shadow-md`, `shadow-2xs`), never harsh pitch-black drop shadows.

---

## 🧩 4. Mandatory Reuse of UI Primitives

Before creating custom modal divs or drawers with manual overlays:
Inspect and reuse the 45+ accessible primitives in [`src/app/components/ui/`](../../../src/app/components/ui/):

* **Drawers / Sidepanels:** Use `<Sheet>` or `<Drawer>` (handles mobile drag gestures and safe-area insets automatically).
* **Modals & Dialogs:** Use `<Dialog>` or `<ResponsiveDialog>`.
* **Buttons:** Use `<Button variant="default|secondary|outline|ghost|destructive">`.
* **Badges:** Use `<Badge variant="outline|secondary|destructive">`.
* **Form Inputs:** Use `<Input>`, `<Select>`, `<Checkbox>`, and `<Switch>`.

---

## 📱 5. Mobile Ergonomics & Safe Areas

For mobile-first touch interfaces:
* Always respect iOS/Android safe area insets: `pb-[max(1.25rem,env(safe-area-inset-bottom))]`.
* Minimum touch target for actionable buttons: `min-h-[44px]` on mobile.
* Prevent horizontal layout overflow on narrow mobile viewports (360px).

---

## ✍️ 6. Tone of Voice & Platform Copy (Linguajar do Ateliê)

All visible copy across pages, navigation, modals, help docs, and buttons must sound **warm, clear, and aligned with a boutique stationery studio (*Papelaria de Afeto*)**, preserving correct Brazilian Portuguese spelling and capitalization.

### Core Vocabulary Guidelines:
* **Prefer human, studio-friendly Portuguese** over cold logistics, corporate, or English IT jargon:
  * **`Início`** instead of `Dashboard` (e.g., menu item, `Voltar ao Início`, `Preferências do Início`).
  * **`Agenda de Entregas`** instead of `Agenda Operacional de Despachos` / `Despacho` (use `Entregas` or `Entregas de hoje`).
  * **`Pedidos em Produção`** (or **`Produção`**) instead of `Esteira de produção` / `Esteira`.
  * **`Resumo Financeiro`** instead of `Pulso financeiro`.
  * **`Painel principal de pedidos`** / **`Lista de pedidos do Início`** instead of `painel operacional` / `tela operacional`.
  * **`Rotina & Prazos do Ateliê`** instead of `Operação Padrão` / `Operação & Prazos` (when referring to studio routine settings).
  * **`Pedidos & Produção`** instead of `Operacional & Produção` (in user permission groups).
  * **`Recursos da Lojinha`** instead of `Feature Flags`.
  * **`Resumo do Dia no Ateliê`** / **`Assistente do Ateliê`** instead of `Briefing Operacional do Dia (Daily Briefing)` / `Assistente Operacional` / `Raio-X do Dia`.
  * **`Central de Ajuda & Guia do Ateliê`** instead of `Central de Ajuda & Manual Operacional`.
  * **`Conexão dos Serviços (Avançado)`** instead of `Roteamento de Backend (Vercel ↔ GCP)` in admin headings (keep technical provider details in helper text).
  * **Title Case consistency in navigation:** e.g., `Links de Acompanhamento` (not `Links de acompanhamento`).

## Widgets MCP Apps no ChatGPT

Before changing an MCP widget, check the current [ChatGPT UI guide](https://developers.openai.com/plugins/build/chatgpt-ui), [UI guidelines](https://developers.openai.com/plugins/concepts/ui-guidelines), and [troubleshooting guide](https://developers.openai.com/plugins/deploy/troubleshooting). These surfaces run inside ChatGPT's sandboxed iframe and must follow both the Luisices brand and the host's layout/theme contract.

* **Version every visual resource:** treat `ui://` resource URIs as cache keys. When HTML, CSS, JavaScript, layout, or interaction changes, publish a new URI version and update `tools/list`, `resources/list`, `resources/read`, tests, and documentation together. Do not expect a cache purge to invalidate ChatGPT's widget cache.
* **Choose the right display mode:** compact summaries and one-step actions may remain inline. Multi-step forms and editing flows should declare `inline` and `fullscreen` in resource metadata (`_meta["openai/ui"].availableDisplayModes`) and `ui/initialize` (`appCapabilities.availableDisplayModes`), then request fullscreen only when `hostContext.availableDisplayModes` confirms support. Keep a usable inline fallback.
* **Respect ChatGPT's visual system:** do not force dark mode or replace host backgrounds/text with a fully branded palette. Use ChatGPT/MCP Apps CSS theme tokens with system color fallbacks; reserve Luisices color for primary accents, badges, and brand details. Consider `@openai/apps-sdk-ui` when its components fit the project.
* **Design for the available mobile area:** use responsive widths and intrinsic height; avoid fixed heights, nested scrolling, horizontal overflow, hover-only controls, and dense multi-step inline forms. Inline cards should stay focused, avoid deep navigation, and use no more than two primary actions at the bottom. Keep touch targets at least 44 px.
* **Preserve a non-UI path:** the MCP tool result must remain useful if the host does not render the widget. Use the shared MCP Apps bridge for initialization and tool calls; declare only the CSP domains the widget actually needs.
* **Verify the real host:** unit tests can verify resource metadata, cache-busting URIs, bridge messages, and responsive CSS, but they do not prove ChatGPT rendering. After deployment, inspect the widget in ChatGPT mobile and desktop, confirm the selected display mode, theme, field sizing, scrolling, and the review/confirmation flow.
