# Clanker Controller — V1 Enterprise Vision, Sovereign Hosting & Governance

Planning note capturing the commercial, German/EU data-residency, and enterprise governance direction for V1+.

- **Strategic reference:** [The (Overdue) Collapse of Vibe Coding Startups](https://www.youtube.com/watch?v=GBvRH4CiZYA) — pure "vibe coding" SaaS wrappers churn out; durable value comes from real daily workflows, verifiable data residency, and safe organizational control.
- **Related docs:** [EU compliance notes](compliance-eu.md), [Legal launch review](legal-launch-review.md), [V1 GPUI & 3D architecture](architecture-v1-gpui.md).

---

## 1. Revenue & Adoption Model (Bottom-Up → Enterprise)

1. **Free / personal CLI trial (bottom-up wedge):** Individual engineers, designers, and operators try Clanker Controller with their existing CLIs (`claude`, `codex`, `agy`, `copilot`) with zero friction.
2. **Internal champion:** Once it proves daily value, users pitch it to their team lead / IT / compliance officer.
3. **Enterprise license (B2B revenue):** Organizations buy seats/licenses for managed deployment, sovereign EU/German model hosting, auditability, role-based guardrails, and SLA support.
4. **Cloudflare-style unit economics:** Free/low-cost personal tier leverages lightweight local execution and free-tier infrastructure (e.g., Cloudflare Workers/KV where applicable), while enterprise contracts fund dedicated GPU/inference servers and operations.

---

## 2. German Data-Residency & Model Tiering

Many German and EU businesses (law firms, tax/accounting, healthcare, defense/industrial engineering, Mittelstand) cannot send client or IP data to US frontier providers like Google, OpenAI, or Anthropic.

- **Immediate hosting path:** Rent dedicated GPU/bare-metal servers from German providers such as **Hetzner** (ISO 27001, German jurisdiction, DSGVO/AVV-ready) and host open-weights models (e.g., **Qwen**, **DeepSeek**, Mistral/Llama equivalents) via an OpenAI-compatible / native provider endpoint inside Clanker Controller.
- **Zero-friction UX:** Sovereign hosted models appear directly in Clanker Controller's model selector alongside CLIs — same UX, strict German data residency.
- **Honest model tiering:**
  - **Frontier CLI tier:** Latest Claude / Codex / Gemini models for personal or non-regulated workloads.
  - **Sovereign DE/EU tier:** Open-weights models a few months behind the frontier, running 100% inside Germany over audited, encrypted routes, with zero third-party training/logging.
- **Open-source verifiability:** Because Clanker Controller is open source, a customer's security team can audit the exact network calls and verify that no prompts, files, or telemetry leave their approved boundary (air-gapped or pinned strictly to their German endpoint).
- **Long-term infrastructure:** Start on rented German infrastructure (Hetzner / EU bare metal) to keep capex near zero; only consider owned hardware / colocation / private data center once enterprise ARR justifies it.

---

## 3. Beyond Coding: What Real Businesses Need

Enterprise buyers are not just software houses. They need agents wired safely into day-to-day operations:

- **Internal tools & ops:** Maintaining internal dashboards, ERP/CRM connectors, invoice/document pipelines, and compliance checklists.
- **Distribution & marketing:** Drafting/managing ad campaigns, storefront updates, localization, product documentation, and release distribution — with **human approval gates** before anything spends money or publishes externally.
- **Tailored workflows via open source:** Companies can fork Clanker Controller or maintain org-specific skills, routines, and MCP integrations — and even let agents customize *safe* workflow layers (skills, templates, UI presets, dashboards) to fit their company.

---

## 4. The Hard Problem: Open Customization vs. Strict Security Guardrails

> *"Open as much as possible, but lock down the floor so an intern — or a prompt injection — cannot break the business, leak client data, or leave us liable as the hosting provider."*

### What stays OPEN (customizable by orgs & agents)
- Org-specific **skills, prompts, routines (`.routine.md`), role presets, and templates**.
- Approved **MCP servers / internal tool connectors** (read-only by default, scoped per role).
- UI layout preferences, branding/themes, project templates, and custom read-only previews.
- Self-hosted forks (under clear license + "modified build = customer-owned liability" terms).

### What MUST stay LOCKED DOWN (hard security floor, especially on hosted/managed tiers)
1. **Admin-locked Policy Profile (cannot be edited by agents or non-admin users):**
   - **Allowed providers & endpoints:** e.g., force *Sovereign DE Only* so an intern cannot accidentally switch a confidential legal chat to an external US API.
   - **Permission ceilings:** Org admin caps maximum `permissionMode` (e.g., `plan` / `ask` / sandboxed read-only for juniors; `fullAccess` disabled or break-glass only).
   - **Network & egress allowlist:** Block unapproved domains, external sharing links, and third-party webhooks/Telegram bridges unless explicitly whitelisted.
2. **Hard Approval Gates on High-Impact Actions ("Four-Eyes" / Policy Guard):**
   - Spending money (ad platforms, cloud provisioning, API caps).
   - Publishing externally (emails, social/ad push, git push to protected branches, customer-facing deploys).
   - Destructive operations (DB drops, bulk deletes, permission changes, credential access).
3. **Strict Tenant Isolation & Liability Boundary (when we host):**
   - Per-tenant isolated inference routing / zero cross-tenant prompt caching, zero prompt retention by default, encrypted transport + AVV (Auftragsverarbeitungsvertrag).
   - **No agent self-modification of security code or policy files** — agents can propose PRs to org skills/workflows, never silently bypass `clankerd` policy enforcement or edit admin config.
   - Immutable **audit log** (who ran what model, which files/tools were touched, who approved external actions) for German/EU compliance & incident forensics.
4. **Fork & Support Boundary:**
   - Clear split between **Signed Official Enterprise Builds** (covered by our SLA & security boundary) and **Customer Self-Modified Forks** (customer assumes responsibility for code changes outside the sanctioned plugin/skill/MCP extension points).

---

## 5. Open Planning Questions (for V1+ Discovery)

- **Licensing model:** Open-core (MIT/Apache core + commercial Enterprise policy/SSO/audit/managed-hosting layer) vs. AGPL + commercial license? (Needs sign-off under `LEGAL-01`.)
- **Extension surface for businesses:** Prefer a signed/sandboxed **Org Plugin / Skill / MCP Pack** layer over encouraging full forks, so companies get custom workflows *and* keep upstream security updates + SLA coverage.
- **First pilot vertical:** Law / tax / engineering Mittelstand in Germany (aligns with `LEGAL-02` source-linked contract review + existing CAD/PDF/Office previews).
- **Localization (`I18N-01`):** Stay English-only during rapid pre-V1 iteration, then introduce proper localization starting with natural, jargon-light **German (`de`)** for non-technical enterprise stakeholders and buyers (followed by additional locales via VS Code `l10n`, webview catalogs, and `apps/desktop/` Rust locale tables).
- **Sovereign model benchmark:** Benchmark Qwen / DeepSeek hosting cost per seat on Hetzner GPU nodes (or German sovereign GPU clouds) vs. expected enterprise seat pricing.
