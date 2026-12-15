# Rico Local-First Signed Catalogs

Static JSON datasets bundled with the Desktop app and refreshable remotely from GitHub / `ricoagent.tech` without requiring an app reinstall.

## Datasets
- `startup-programs.json` — Target: **100 Startup Programs** (cloud, AI, SaaS, dev-tool & student credit programs)
- `partner-affiliates.json` — Target: **10 Partner Referral / Affiliate Integrations** (Day-1 monetization)
- `active-investors.json` — Target: **200 Active Investors** (VCs, micro-funds, angels, accelerators)

## Contract
Every file conforms to `SignedCatalogEnvelope<T>` in `packages/protocol/src/catalogs.ts`.
When remote refresh is enabled, the desktop app verifies the Ed25519 `signature` before updating its local SQLite cache.
