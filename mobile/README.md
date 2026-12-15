# Rico Mobile Companion (Android + iOS — Deferred to v1.5)

> **MVP Note:** Day-1 phone control is powered via **Telegram** (local long-polling) and **WhatsApp** (local linked-device QR) inside the Desktop app at $0 infra cost.
> This directory reserves the isolated boundary for the standalone **Expo (React Native)** mobile companion app in v1.5.

## Conflict-Free Rules
1. **Single codebase for Android & iOS:** Uses Expo CNG (`app.json`) so native `mobile/android/` and `mobile/ios/` folders are generated at build time (`npx expo prebuild` / EAS Build) and remain `.gitignored`.
2. **Isolated dependencies:** `mobile/` maintains its own `package.json` and `package-lock.json` so React Native / Metro never collide with root Next.js, `better-sqlite3`, or `playwright`.
3. **Shared types only:** Import pure TypeScript contracts from `../packages/protocol/src/index.ts` (zero Node or DOM runtime dependencies).
4. **Excluded from root tooling:** Already excluded in root `tsconfig.json`, `.eslintignore`, and `.gitignore`.
