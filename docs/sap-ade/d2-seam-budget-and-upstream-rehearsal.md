# Итоговый потолок бюджета upstream-шва и репетиция синхронизации D2 (`#250`)

Финальный отчёт программы D2 (`#250`, `MR-30`): закрепление жёсткого потолка `UPSTREAM_LINE_BUDGET` без расширения списка исключений и локальная репетиция слияния со свежим тегом upstream T3 Code через `scripts/sap-ade/sync-upstream.mjs`.

## 1. Итоговый потолок `UPSTREAM_LINE_BUDGET` (`606 / 606`)

База сравнения: `v0.1.17` (`7d83e0cad934e53da313b1e4e410695d9706669d`).

- **Фактический размер шва:** `606` строк (`+449 / -157`) в `69` существующих upstream-файлах (`243` hunks).
- **Новый потолок в CI:** `UPSTREAM_LINE_BUDGET = 606` (снижен с `905`, буфер `0` строк).
- **Инварианты ADR D2:** `0` нарушений `RED_ZONE`, `0` новых исключений в `EXEMPT_UPSTREAM_FILES` / `EXEMPT_UPSTREAM_PREFIXES`, `0` хрупких хаков.

### 1.1. Разбивка по подсистемам

| Подсистема  | Файлов | Добавлено |  Удалено | Итого строк |   Hunks |
| ----------- | -----: | --------: | -------: | ----------: | ------: |
| `web`       |     25 |      +226 |      -80 |         306 |     114 |
| `server`    |     24 |      +127 |      -53 |         180 |      80 |
| `provider`  |      5 |       +41 |      -21 |          62 |      24 |
| `other`     |      7 |       +25 |       -1 |          26 |      12 |
| `shared`    |      5 |       +16 |       -2 |          18 |       7 |
| `contracts` |      3 |       +14 |        0 |          14 |       6 |
| `desktop`   |      0 |         0 |        0 |           0 |       0 |
| **Итого**   | **69** |  **+449** | **-157** |     **606** | **243** |

### 1.2. Почему чистый срез ниже `540` невозможен без регрессий

После волн изоляции D2 (`#221`, `#240`–`#248`) в составе `606` строк остались две чётко разделимые части:

1. **Общие продуктовые исправления PR UI T3 Code (`~233` строки, не SAP-специфичный шов):**
   - `#232` (удержание pending-состояния кнопок мержа/действий PR до обновления деталей с хоста): `apps/web/src/components/pullRequest/usePullRequestActions.ts` (`86`), `PullRequestStackMenu.tsx` (`52`), ~`41` строка в `PullRequestDetailPanel.tsx`, `packages/client-runtime/src/state/pullRequests.ts` (`11`) — итого ~`190` строк.
   - `diffExpandFailure` (диагностика ошибки раскрытия контекста диффа и скрытие сломанной стрелки): `apps/web/src/components/pullRequest/PullRequestCodeTab.tsx` (`43` строки).
2. **Минимальные точки интеграции SAP ADE и провайдерные хуки (`~373` строки в `65` файлах):**
   - Крупнейшие оставшиеся адаптерные стыки уже сведены к тонким вызовам вынесенных модулей: `packages/provider-opencode/src/server/driver.ts` (`29`, `#246`), `CodexAdapter.ts` (`28`, `#244`), `ServerBrowserPage.ts` (`28`, `#248`), `packages/provider-opencode/src/server/v2/adapter.ts` (`22`, `#247`), `FeedbackReport.ts` + тест (`25`), `rightPanelStore.ts` (`13`, `#241`), `changedFileKind.test.ts` + `changedFileKind.ts` (`15`), `providerMaintenanceRunner.ts` (`12`, `#245`), `CheckpointService.ts` (`11`).
   - Оставшиеся `55` файлов содержат от `1` до `9` строк каждый.

Опустить `upstreamLines` ниже `540` (убрать ещё ≥ `67` строк) без отката исправлений PR UI (`#232`, `diffExpandFailure`) или нарушения правил ADR D2 #2/#4 (расширение `EXEMPT_UPSTREAM_FILES` либо monkey-patching) невозможно. После принятия аналогичных фиксов в upstream T3 Code или следующей синхронизации upstream эти `~233` строки исчезнут из диффа естественным образом, и потолок можно будет дополнительно снизить до `~373`.

## 2. Репетиция обновления upstream T3 Code

На момент репетиции последним стабильным тегом upstream остаётся текущая база `v0.1.17` (`7d83e0cad934`). Для реального стресс-теста слияния взята самая свежая опубликованная nightly-сборка upstream:

- **Целевой ref / тег:** `v0.1.18-nightly.20261225.6761` (`07d2547b1d501fe15d43c13e8d78d885459a0605`, `2026-12-24 18:36:30 -0800`).
- **Масштаб дельты upstream с `v0.1.17`:** `2 184` коммита, `6 330` затронутых файлов.
- **Проверенные сценарии (без `git push` и без мутации `origin`):**
  1. Сухой прогон `node scripts/sap-ade/sync-upstream.mjs --dry-run --no-fetch --allow-nightly --tag v0.1.18-nightly.20261225.6761 --json`.
  2. Полный локальный прогон `sync-upstream.mjs` на временном sibling worktree (`../rehearsal-250-upstream-sync`): подтверждено создание `refs/sap-ade-backups/pre-sync-*`, запуск `git merge --no-commit --no-ff`, корректное обнаружение негенерируемых конфликтов, безопасный `merge --abort` (`mergeAborted: true`, чистое рабочее дерево) и последующая полная очистка временного worktree, backup-ref и временного тега.
  3. Инспекция каждого конфликтного hunks в `git merge --no-commit --no-ff v0.1.18-nightly.20261225.6761` во временном worktree.

### 2.1. Сводка поверхности конфликтов

Из `6 330` изменённых upstream-файлов и `982` файлов, затронутых в форке, конфликты возникли в **`56` файлах** (`1` генерируемый + `55` негенерируемых):

| Категория конфликтов                            | Файлов | Характер разрешения                                                                                      |
| ----------------------------------------------- | -----: | -------------------------------------------------------------------------------------------------------- |
| Генерируемые (`pnpm-lock.yaml`)                 |      1 | Авторазрешение скриптом `sync-upstream.mjs` (`--ours` + `pnpm install`)                                  |
| Локализации Takt (`i18n/translations/*.json`)   |     22 | Exempt: пересборка/ребрендинг переводов `vp run i18n:generate`                                           |
| Ребрендинг Takt UI/Desktop + `README.md`        |     17 | Exempt: сохранение брендовых строк Takt поверх нового upstream-кода                                      |
| Бэкпорт Jira DC (`#43107`)                      |      2 | Exempt: перенос subpath-импорта (`@t3tools/contracts/issue`, `effect/http/*`)                            |
| Прочие exempt (`build-desktop-artifact`, `#67`) |      2 | Exempt: сохранение форк-строки лога и 3 browser-тестов `sap-transport`                                   |
| **Неисключённый upstream-шов (D2)**             | **12** | **Всего `17` небольших hunks** (из `69` файлов шва `57` — **82.6%** — без конфликтов)                    |
| **`RED_ZONE` (4 файла с allowance)**            |  **0** | Все 4 файла (`McpHttpServer.ts`, `ChatView.tsx`, `settingsSearch.ts`, `vite.config.ts`) смержились чисто |

> Примечание по тулингу: `sync-upstream.mjs --dry-run` включил 4 файла из `RED_ZONE_LINE_ALLOWANCE` в поле `redZoneTouched` (проверяется `RED_ZONE.has(file)` без учёта allowance), однако реальных merge-конфликтов в `RED_ZONE` не было (`0`).

### 2.2. Детальный разбор всех 12 конфликтов неисключённого шва

|   # | Файл                                                         | Hunks | Причина конфликта                                                                                                   | Способ разрешения                                                                            |
| --: | ------------------------------------------------------------ | ----: | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
|   1 | `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts` |     1 | Соседний импорт (`sapMcpAppSuppression` vs `createScopeStopper`)                                                    | Сохранить обе строки импорта                                                                 |
|   2 | `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`  |     2 | Upstream сменил форму tuple `[[mcpSession, mcpServerNames], backgroundCompaction]` и ленивый `readThreadMcpSession` | Адаптировать 2 вызова `CodexThreadLifecycle.skipMissingMcpServer` и проброс `mcpSession`     |
|   3 | `apps/server/src/orchestration-v2/ProjectionStore.ts`        |     1 | Реорганизация блока импортов в upstream (сами вызовы `sapTodoListSettle` смержились чисто)                          | Вернуть 1 строку импорта `sapTodoListSettle.ts`                                              |
|   4 | `apps/server/src/orchestration-v2/ThreadLaunchService.ts`    |     1 | Upstream убрал `.pipe(Effect.map(...))` у `generateBranchName`                                                      | Прицепить `.pipe(catchWithBranchNameFallback(...))` к новому вызову                          |
|   5 | `apps/server/src/preview/ServerBrowserPage.ts`               |     1 | Соседний импорт (`previewTypingGuard` vs `rawAsset`; вызов `createPreviewTypingGuard` чист)                         | Сохранить оба импорта                                                                        |
|   6 | `apps/web/package.json`                                      |     1 | Обновление `@pierre/words` (`t3.8` → `t3.9`) строкой выше `"@sap-ade/ui": "workspace:*"`                            | Взять upstream-версию `@pierre/words` и сохранить `"@sap-ade/ui": "workspace:*"`             |
|   7 | `apps/web/src/components/chat/ThreadDetailsPrRow.tsx`        |     1 | Соседняя строка (`sapPr.threadRow(...)` vs новый `showChecks`)                                                      | Оставить ранний `if (sap) return sap;` перед `showChecks`                                    |
|   8 | `apps/web/src/components/chat/ThreadErrorBanner.tsx`         |     1 | Перевод импорта на `@t3tools/contracts/orchestrationV2` рядом с `withSapFailover`                                   | Взять upstream subpath import и сохранить `withSapFailover`                                  |
|   9 | `apps/web/src/components/pullRequest/PullRequestCodeTab.tsx` |     5 | Общий фикс `diffExpandFailure`: upstream добавил `useStableCallback` и вынес CSS в `.css?inline`                    | Обернуть `expandFailures.wrapLoader` в `useStableCallback`, склеить `DIFF_EXPAND_FAILED_CSS` |
|  10 | `packages/provider-core/package.json`                        |     1 | Upstream упростил `exports` с `{ types, import }` на короткие строковые пути                                        | Добавить `"./server/mcpApps": "./src/server/mcpApps.ts"` в новом формате                     |
|  11 | `packages/provider-opencode/src/server/v2/adapter.ts`        |     1 | Переход upstream на ленивое `disabled: true` + `connect` (остальной шов `#247` смержился чисто)                     | Передать `openCodeMcpLocalEnvironment(server.transport.env, threadId)` в `Mcp.LocalConfig`   |
|  12 | `packages/shared/src/changedFileKind.ts`                     |     1 | Расширение regex `TEST_NAME` в upstream (`.bats`, `.feature`, `.robot`, `.tests.ps1`)                               | Дописать `\|\.clas\.testclasses\.abap$` в обновлённый `TEST_NAME`                            |

Все ключевые изолированные в D2 точки (`PullRequestDetailPanel.tsx`, `PullRequestStackMenu.tsx`, `usePullRequestActions.ts`, `rightPanelStore.ts`, `RightPanelTabs.tsx`, `RightPanelSurfaceContent.tsx`, `packages/provider-opencode/src/server/driver.ts`, `providerMaintenanceRunner.ts`, `AntigravityAdapter.ts`, `AntigravityDriver.ts`, `CheckpointService.ts`, `CheckpointDiffQuery.ts`, `FeedbackReport.ts`, `PullRequestService.ts`, `IssueService.ts`, `packages/contracts/*`, `packages/client-runtime/*`) смержились **полностью без конфликтов**.

### 2.3. Команды воспроизведения репетиции

```sh
# 1. Получить целевой тег upstream (без изменения веток и origin)
git fetch --no-tags upstream refs/tags/v0.1.18-nightly.20261225.6761:refs/tags/v0.1.18-nightly.20261225.6761

# 2. Сухой прогон (read-only, через git merge-tree)
node scripts/sap-ade/sync-upstream.mjs --dry-run --no-fetch --allow-nightly --tag v0.1.18-nightly.20261225.6761 --json

# 3. Полная локальная репетиция в изолированном sibling worktree
git worktree add --detach ../rehearsal-upstream-sync HEAD
node scripts/sap-ade/sync-upstream.mjs --no-fetch --allow-nightly --tag v0.1.18-nightly.20261225.6761 --repo ../rehearsal-upstream-sync --json

# 4. Очистка после репетиции
git worktree remove --force ../rehearsal-upstream-sync
git tag -d v0.1.18-nightly.20261225.6761
# при необходимости удалить созданный backup ref: git update-ref -d refs/sap-ade-backups/pre-sync-<ts>
```
