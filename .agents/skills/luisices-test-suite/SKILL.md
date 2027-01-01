---
name: luisices-test-suite
description: >-
  Use this skill to execute, diagnose, and validate the Luisices test suite,
  including TypeScript typechecking, Vitest unit/integration tests, Firestore
  security rules testing, and Playwright E2E suites.
---

# Luisices Test Suite Runbook

This skill outlines the strict workflow for testing, verifying, and debugging the Luisices codebase.

## 1. Quick Quality Check (Always Run First)

Before submitting or reviewing code, always run the static type checker:

```bash
npm run typecheck
```

If TypeScript errors occur, resolve them first before running tests.

---

## 2. Unit and Integration Tests (Vitest)

Luisices uses **Vitest** for fast unit and backend testing.

### Running all unit tests:
```bash
npm run test:unit
```

### Running specific test files:
```bash
npx vitest run tests/unit/users-and-invites.test.ts
npx vitest run tests/unit/cdn-and-image-optimizer.test.ts
```

### Watch mode (during active development):
```bash
npm run test:unit:watch
```

### Cloud Functions refactors

When changing a callable, HTTP function, scheduled function, or its module boundaries, validate both behavior and loading/deploy isolation:

```bash
npm run typecheck
npm --prefix functions run lint
npx vitest run tests/unit/functions-coverage.test.ts
npx vitest run tests/unit/<focused-test>.test.ts tests/unit/functions-startup.test.ts
```

- Prefer unit tests around extracted logic with injected Firestore, network, clock, and authorization dependencies. Cover success, invalid input, denied access, provider/database failures, and side effects that must not happen on rejected requests.
- Startup tests should verify the public export still points to the expected handler, callable secrets/configuration and telemetry remain attached, and unrelated domains are not loaded.
- The deploy coverage test protects the explicit domain-to-export map and workflow integration. Update `scripts/functions-deploy-map.mjs` and `tests/fixtures/functions-exports.json` when exports or module scopes change.
- Run Firestore Emulator integration tests when security rules, transactions, or Firestore-specific behavior changes. Run Playwright E2E when a user-facing flow or frontend/backend contract changes; do not treat a backend unit test as a substitute for an E2E test when the UI behavior changed.
- Do not claim a test passed if the runner failed before executing it. Record the exact environment/dependency error and use CI or a supported Node environment to complete the check. Do not delete lockfiles or `node_modules` to work around an optional native dependency error without first confirming the intended platform and package setup.

---

## 3. Firestore Rules Testing

Security rules in `firestore.rules` must stay within Firestore's per-request expression-evaluation budget and validate user/admin permissions. Use the emulator integration suite; there is no `test:firestore` npm script:

```bash
npm run test:integration
```

`npm run test:integration -- <file>` does **not** work: npm appends the path after the quoted emulator command and `firebase emulators:exec` fails with `Too many arguments`. To run a single integration file:

```bash
npx firebase emulators:exec --config firebase.test.json --project demo-luisices-review --only firestore,storage \
  "npx vitest run --config vitest.integration.config.ts tests/integration/firebase-regressions.test.ts"
```

Unit runs with the default reporter may print nothing on success in non-TTY shells; use `npx vitest run --reporter=verbose <file>` when you need per-test evidence.

Order, quote, and Firebase regression tests live in `tests/integration/` and run with `vitest.integration.config.ts` and the Firestore Emulator. Do not invoke those files with the default Vitest configuration and assume the emulator is present. Tag validation has separate creation and update paths; preserve the currently tested paths and 20-tag regression coverage. Do not describe batching as a guarantee against expression or depth limits without testing the changed rules in the emulator.

---

## 4. End-to-End Tests (Playwright)

For E2E tests, the Firebase Emulator should be running or mocked:

### Run customer or product tests:
```bash
npm run test:customers
npm run test:products
```

### Run against the Firebase Emulator:
```bash
npm run test:e2e:emulator
```

### Termux / Android com Chromium do sistema

O pacote Playwright padrão pode parar com `Unsupported platform: android` ao procurar um browser próprio. Quando o ambiente for Termux e Chromium já estiver instalado, desative a busca do cache do Playwright e aponte o projeto ao binário do sistema. Não execute `playwright install` nesse ambiente:

```bash
PLAYWRIGHT_BROWSERS_PATH=0 \
PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(command -v chromium-browser 2>/dev/null || command -v chromium)" \
npm run test:catalog-preview
```

As configs `playwright.config.ts` e `playwright.catalog-preview.config.ts` passam esse caminho a `launchOptions.executablePath` e usam `--no-sandbox --disable-gpu`. Para outra suíte, aplique as mesmas variáveis ao script Playwright correspondente. Se o comando falhar antes de abrir o Chromium, registre a saída exata e confira `command -v chromium-browser || command -v chromium` e `chromium --version`; não conte esse caso como teste executado.

### Automação Android via CDP (`playwright-termux`)

Se o Playwright Node continuar falhando antes de executar testes no Android/Termux, use o Chromium nativo com a biblioteca [`playwright-termux`](https://github.com/HOLYMFBULL/playwright-termux), que dirige o navegador por Chrome DevTools Protocol (CDP). Não tente baixar os browsers Linux do Playwright no Android.

Pré-requisitos documentados pelo projeto: Python e o pacote `chromium-browser` do Termux. Instale a biblioteca no ambiente Python do Termux (`python -m pip install playwright-termux`) e use `from playwright_termux import Chromium`; o modo headless usa `with Chromium(headless=True) as browser`, `page = browser.new_page()` e as APIs de navegação/locators da biblioteca. Para inspeção visual, o projeto documenta `headless=False` com Termux:X11 em execução e `DISPLAY=:0`.

Use CDP para executar verificações reais de browser no Android quando o runner Node não subir; não declare que a suíte `@playwright/test` passou: scripts Python/CDP são uma camada de prova separada. Prefira automatizar os mesmos cenários e seletores de `tests/viewport/` e registrar o comando/script, dispositivo/Chromium, resultados e limites. A suíte Node continua sendo executada pelo Chromium do sistema quando esse caminho funcionar. Viewport emulado não prova Safari/iOS nem comportamento de aparelho que depende de APIs nativas.

---

## 5. Known Gotchas & Troubleshooting

1. **`ReferenceError: Image is not defined`**:
   - Node.js/Vitest does not have browser DOM `Image`. Ensure `src/app/utils/imageOptimizer.ts` checks `typeof window !== 'undefined'` before accessing Canvas/Image APIs.

2. **Functions Emulator Secrets Missing**:
   - Workflows look for `functions/.secret.local`. If running emulators locally, copy `functions/.secret.local.example` to `functions/.secret.local`.

3. **SuperFrete in Production**:
   - `SUPERFRETE_SANDBOX_TOKEN` and its endpoints are strictly scoped to development and emulators (`luisices-dev`). Never import or require them in production paths.
4. **Termux/Linux optional native packages**:
   - Vitest may fail during startup if npm omitted the platform-specific Rollup package (for example, `@rollup/rollup-linux-arm64-gnu`). This is an environment/dependency installation failure, not a passing or failing assertion. `CI=true` does not supply a missing native package. Preserve the lockfile and existing `node_modules`; complete the tests in project CI or another supported environment and report the limitation accurately.
