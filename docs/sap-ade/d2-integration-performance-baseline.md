# Матрица интеграционных и нагрузочных проверок D2 (`#249`)

Базовая линия стабильности и производительности Takt после завершения рефакторингов D2 (`#243`–`#248`, upstream-шов `606 / 905` строк, `0` `RED_ZONE`, Go-sidecar `v1.5.0`).

## 1. Интеграционная матрица

| Контур                                | Набор проверок                                                                                                                                                             | Результат                                                                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Гейты и упаковка**                  | `check-seam-budget.mjs`, `check-upstream-drift.mjs`, `verify-desktop-packaging.mjs --require-binary`, `sync-skills.mjs --check`, `scripts/sap-ade/*.test.mjs`              | `PASS` (`606 / 905` строк, `0` `RED_ZONE`, `179` script-тестов)                         |
| **SAP ADE пакеты**                    | `@sap-ade/core`, `@sap-ade/t3-adapter`, `@sap-ade/ui` (typecheck, lint, fmt, knip, unit)                                                                                   | `PASS` (`108` файлов, `1 073` теста)                                                    |
| **Web (Chromium + unit)**             | `apps/web/src/sapAde` unit + Chromium browser tests + `pullRequestActionPending.browser.test.tsx`                                                                          | `PASS` (`18` unit + `27` browser файлов SAP ADE)                                        |
| **Web Real-Browser E2E (Go sidecar)** | `pnpm run sap-ade:e2e -- --workers 1 ... scenarios/sap-ade-smoke.e2e.ts scenarios/sap-ade-pr-smoke.e2e.ts`                                                                 | `PASS` (`2` файла, `4 / 4` сценария, `70.35s`)                                          |
| **Desktop Electron**                  | `pnpm run build:desktop`, `apps/desktop` (IPC, preload, main, window, updates, backend recovery), `effect-tsgo vp check apps/desktop`, `install-local-linux.mjs --dry-run` | `PASS` (`129` файлов, `741` пройден / `1` skipped)                                      |
| **Remote / Multi-environment**        | `apps/server` (`auth`, `cloud`, `environment`, `peer`, `relay`), `@t3tools/client-runtime`, `sapRemoteDpop.contract.test.ts`, браузерные тесты маршрутизации окружений     | `PASS` (`22` server/runtime файла — `147` тестов; `7` web browser файлов — `55` тестов) |
| **Серверные и провайдерные D2-швы**   | `apps/server/src/sapAde/*`, OpenCode MCP Apps & binary discovery, Codex lifecycle, Antigravity maintenance, Preview typing guard, Jira/SAP trackers                        | `PASS` (`34` файла, `300` тестов)                                                       |

## 2. Базовая линия производительности UI

### 2.1. Chromium UI-бенчмарк (`apps/web/src/sapAde/sapD2PerformanceBaseline.browser.test.tsx`)

| Операция / инвариант                                                         | Измеренное значение                         | Целевой порог |
| ---------------------------------------------------------------------------- | ------------------------------------------- | ------------- |
| Открытие `SapRightPanel` (24 объекта, транспорт)                             | `63.8 ms`                                   | `< 3 000 ms`  |
| Переключение вкладок `Объекты ↔ Транспорты` (4 цикла)                        | `66.6–83.3 ms`                              | `< 500 ms`    |
| Прогон ширины правой панели (`320 → 480 → 640 → 320 → 420 px`)               | `166.6 ms`                                  | `< 2 000 ms`  |
| Рендер `SapPrWorkspace` (3 ABAP-файла, 240+ строк диффа, 10 тредов ревью)    | `81.0 ms`                                   | `< 4 000 ms`  |
| Переключение вкладок SAP PR (`Обзор` / `Коммиты` / `Код`)                    | `116.6 ms` / `83.2 ms` / `116.8 ms`         | `< 1 000 ms`  |
| Переключение темы Takt Classic (`Light → Dark` / `Dark → Light`)             | `33.2 ms` / `33.4 ms`                       | `< 1 000 ms`  |
| Прогон ширины `SapPrWorkspace` (`320 ↔ 640 ↔ 960 px`)                        | `166.6 ms`                                  | `< 2 000 ms`  |
| Непрерывные CSS-анимации в состоянии покоя (`document.getAnimations()`)      | `0` (панель), `0` (PR), `0` (после unmount) | `0`           |
| Утечки DOM и `requestAnimationFrame` после 10 циклов mount/unmount           | `domNodeDelta = 0`, `danglingRafCount = 0`  | `0`           |
| Ошибки `ResizeObserver loop` в SAP-панелях и толстые левые бордеры (`> 1px`) | `0` / `0`                                   | `0`           |

### 2.2. Real-Browser E2E PR-телеметрия (`scenarios/sap-ade-pr-smoke.e2e.ts`)

| Метрика                               | Значение                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| Открытие SAP PR (`prOpenMs`)          | `191 ms` (серия прогонов: `191–256 ms`)                                               |
| Открытие диффа коммита (`diffOpenMs`) | `91 ms` (серия прогонов: `74–91 ms`)                                                  |
| HTTP-запросы при открытии PR / диффа  | `5` SAP API (`0` лишних, `0` WS-фреймов) / `1` SAP API (`0` SAP mock, `0` WS-фреймов) |

## 3. Команды воспроизведения

```sh
# Единый прогон гейтов, пакетов SAP ADE, D2 seam-тестов и Chromium browser-тестов
node scripts/sap-ade/verify.mjs --full --ui

# Real-browser E2E против скомпилированного Go-sidecar
SAP_ADE_REQUIRE_SIDECAR=1 pnpm run sap-ade:e2e -- --workers 1 --assertion-timeout 30000 scenarios/sap-ade-smoke.e2e.ts scenarios/sap-ade-pr-smoke.e2e.ts

# Сборка и тесты Desktop Electron
pnpm run build:desktop
pnpm --filter @t3tools/desktop exec vp test run --passWithNoTests

# Бюджет upstream-шва
node scripts/sap-ade/check-seam-budget.mjs --json
```
