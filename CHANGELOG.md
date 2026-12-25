# Changelog

История релизов внутреннего SAP ADE форка T3 Code. Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии следуют [Semantic Versioning](https://semver.org/).

Релизные ноты для окна автообновления Desktop-приложения хранятся по одному файлу на релиз в [`docs/sap-ade/releases/`](docs/sap-ade/releases/).

## [Unreleased]

## [1.6.1] - 2026-12-25 (T3 Code 0.1.17)

### Added

- feat(sap-ade): expose sap_pr_update lifecycle tool from takt-core v1.6.1 (#276)

### Fixed

- fix(server): route sap-pr/* MCP pull_request tools to SAP PR backend (#275)
- fix(release): add fetch retry and gh auth token fallback in publish-gitlab-updates
- fix(ci): ensure SAP ADE sidecar before gates test in release workflow

### Changed

- chore(sap-ade): sync takt-core v1.6.1 sidecar lock and skill bundle
- chore(skills): document worker self-ping and workflow orchestrator push
- chore(skills): document tiered worker model routing and opt-in self-review
- chore(sap-ade): sync takt-core v1.6.0 contracts, sidecar lock, and 2x2 compatibility (#267)
- docs(skills): forbid [ci skip] on release-notes merge commits before tagging
- ci(sap-ade): make E2E smoke job a blocking CI gate (#269)
- docs(skills): record 6-slot parallelism, remote safety net, release-notes gate, and core MR checklist
- chore(sap-ade): закрепить итоговый потолок бюджета upstream-шва 606 и зафиксировать репетицию sync (#250)

## [1.5.1] - 2026-12-25 (T3 Code 0.1.17)

Sidecar: `takt-core v1.5.0` (без изменений)

### Исправления

- **Раскрытие контекста, пакетные черновики ревью и Markdown в PR:** восстановлено разворачивание скрытых строк контекста в диффе `SapPrWorkspace`, добавлены пакетные черновики inline-замечаний с отправкой одним ревью и включён рендеринг Markdown в описании и комментариях PR (`#270`).

### Внутренние изменения и инфраструктура

- **Изоляция серверных и preview-врезок:** вынесены во внешние модули жизненный цикл тредов Codex (`#244`), диагностика и обслуживание Antigravity (`#245`), выбор бинарника и MCP Apps для OpenCode (`#246`, `#247`) и защита фокуса ввода в preview (`#248`).
- **CI и процессы разработки:** переведён кэш `test`/`web-test` на `v3-zstd` с параллельными статическими проверками и автокэшем sidecar; оркестрация Takt, скиллы и CI-вебхуки перенесены в нативный T3 Code, обновлены скиллы оркестратора.

## [1.5.0] - 2026-12-23

Sidecar: `takt-core v1.5.0`

### Новые возможности

- **Новое рабочее пространство PR по умолчанию:** завершено `SapPrWorkspace` (вкладка кода, ABAP-дифф, цикл ревью, восстановление), включено по умолчанию; добавлена интерактивная панель диффа с маркерами ATC и вкладка ABAP Unit Tests (`#130`, `#133`, `#236`–`#239`, `!279`).
- **Работа с кодом на уровне методов:** планирование PR, эскалация, ключи пересечений, выполнение и preflight на уровне методов (инварианты I-01..I-05), а также отображение имён методов в баннерах занятости и чужих блокировок (`#131`, `!282`, `takt-core!191`, `takt-core!194`).
- **Точная навигация и контекст для агента:** pure-Go tree-sitter ABAP outline, RPC `sap.navigation.outline`, переключение UI outline на новый контракт, outline-срезы исходного кода и обогащение `sap_outline` (`#129`, `#132`, `!275`, `takt-core!190`, `takt-core!192`).
- **Четыре новые карточки MCP Apps в чате:** Where-Used, Version Timeline, Locks Queue и Enhancements с виджетами, парсерами и привязками инструментов (`#134`, `!281`, `takt-core!193`).
- **Запись классов сообщений и реализаций BAdI:** поддержка создания, изменения и удаления классов сообщений (MSAG) и записи реализаций BAdI (ENHO `BADI_IMPL`) через DDIC API (`#227`, `#228`, `takt-core!188`, `takt-core!189`).

### Улучшения и исправления

- **Упрощённые настройки профилей и ландшафта:** переработаны экраны «Профили и ландшафт», убраны файлы реквизитов из UI (`#173`, `!280`).
- **Стабильный Jira в SAP-проектах:** исправлены резолв Jira-трекера и загрузка вложений Jira; подключены тесты Jira в GitLab и GitHub CI (`#183`, `!274`).
- **Очистка SAP UI и изоляция врезок:** очищен CSS SAP UI (Takt Classic оставлен только как тема), удалены устаревшие SAP-врезки из upstream PR views и мёртвые обёртки, изолированы правая панель, failover и release notes, снижен потолок seam budget (`#235`, `#240`–`#243`, `!283`).
- **Синхронизация и стабильность:** синхронизированы контракты, скиллы и `sidecar.lock.json` с `takt-core v1.5.0`; исправлены `unitRunResponse` в мок-сервере, обработка method-level PUT, локаторы `sap-ade-smoke.e2e.ts`, отложенные обновления `ResizeObserver` в `rAF`, диагностика фаз PR smoke и закрытие концов `io.Pipe` перед `Conn.Close` в `setupBoundEngineForPackageA` (`#135`, `!291`).

## [1.4.9] - 2026-12-23

Sidecar: `takt-core v1.4.10`

### Исправления

- **Удержание ожидания при слиянии PR:** кнопки слияния и действий PR остаются в состоянии ожидания до получения обновлённых данных, чтобы не провоцировать повторное нажатие (`#232`).
- **Стабильный поиск в репозитории SAP:** исправлено отображение результатов поиска объектов при переключении вкладок репозитория (`!277`).

## [1.4.8] - 2026-12-23

Sidecar: `takt-core v1.4.10`

### Исправления и улучшения

- **Устойчивость к лимиту SAP-сессий:** при временной нехватке свободных подключений (`HTTP 429`) Takt автоматически выжидает паузу по `Retry-After` и повторяет запрос (включая write-операции до старта мутации; `#224`).
- **Корректная отправка отчётов о заливке:** итоги публикаций (включая слияние SAP PR) отправляются на активный профиль `sap-mcp` с сохранением номера отчёта (`#225`).
- **Точная версия клиента в запросах:** все обращения к серверу SAP передают фактическую версию установленного Takt и единое имя клиента `takt` (`#223`).

## [1.4.7] - 2026-12-23

Sidecar: `takt-core v1.4.9`

### Надёжность и исправления

- **Честное подтверждение транспорта (CTS):** публикация завершается только после подтверждения попадания объектов в нужный транспортный запрос (`#195`–`#208`).
- **Защита от дублей при обрыве связи:** при потере ответа фиксируется незавершённая публикация без повторного создания транспорта или скрытого повтора записи до сверки.
- **Фиксация утверждённого кода:** одобренные изменения защищены от незаметной подмены при автосинхронизации.
- **Надёжные проверки и эксклюзивная публикация:** полноценный `syntax_arch` gate и блокировка одновременного запуска публикации одного PR.
- **Интерфейс восстановления:** исправлено отображение счётчиков шагов и скрыт небезопасный повтор при требовании сверки с SAP (`#229`).

## [1.4.6] - 2026-12-22

Sidecar: `takt-core v1.4.8`

### Исправления

- **SAP PR (UI):** полировка текстов и прогресс-подписей в карточке PR (`#190`).
- **CTS:** автоматическое создание собственной Workbench-задачи при preflight merge в SAP PR (`#191`).
- **Движок SAP PR:** устранён deadlock при закрытии движка после ATC (`#192`).
- **MCP / OpenCode:** корректная передача `threadId` при смене контекста (`#193`).
- **Инфраструктура:** обновлены ссылки активных репозиториев после переноса в `agents/sap-ade` (`#138`).

## [1.4.5] - 2026-12-22 (T3 Code 0.1.16)

### Fixed

- fix(sap-pr): support publishing legacy PRs without `ownerThreadId` in sidecar v1.4.7 (#188)
- fix(sap-ade-ui): surface publish errors and remove duplicate CTA in `SapPrMergeStatusBanner` (#187, #188)
- fix(i18n): translate "Sent by Takt" notification label in `ru.json` (#189)

### Changed

- chore(core): sync `takt-core v1.4.7`, `sidecar.lock.json`, and skills bundle `1.4.7` (0 upstream seam growth)

## [1.4.4] - 2026-12-22 (T3 Code 0.1.16)

### Added

- feat(sap-ade): expose provider `mcpServers` in `orchestrator_capabilities`, add `FAILED_PRECONDITION 400` model failover retry CTA, and disambiguate duplicate profile labels by `system` (#182)
- feat(sap-ade): format SAP PR diff headers in SAP object style and add `testclasses` visibility toggle (#164)
- feat(sap,agentmcp): unify tool aliases, user filter, `=====CMxxx` resolve, and `CCAU` diagnostics in sidecar v1.4.6 (#180)
- feat(skills): add DoR CTS lock check, optional incremental `abaplint`, and orchestrator rules in `skillsbundle` v1.4.6 (#177, #182)

### Fixed

- fix(sap-ade): deduplicate `needs_attention` wake-ups by `(prId, jobId, errorCode)` and ignore stale `STALE_SOURCE` events (#174)
- fix(sap-ade): suppress broken `sap-pr-card` on `dryRun: true`/`pr: null`, add `.sap-ade` checkpoint diff baseline, settle stuck `running` `todo_list`, project `linkedPullRequest`, batch `transport-status` cards, and fix `t3_feedback`/`fork`/`generateBranchName`/`McpHttpServer`/`preview_act` (#181)
- fix(sap-ade): normalize legacy SAP PR diff headers and paths for context expansion (#184)
- fix(sap-ade-ui): align SAP PR header actions and localize progress badge (#185)
- fix(sap-ade-ui): align thread SAP profile switcher row with native details and `SapLogoIcon` (#186)
- fix(sap-ade-ui): normalize structured checkout/export warnings and single-env `sap.settingsTest` payload for stored keyring (#172, #177)
- fix(sap): honest `TEST / PRD` verification, real `sap_table_data` errors, REST concurrency `<= 2`, and HTTP 503 retry in sidecar v1.4.6 (#175, #176)
- fix(abap): default `sap_format` to `changedOnly` with ranged indent and `CLASS/ENDCLASS` balance fixes (#179)
- fix(agentmcp,engine): check spill threshold by `sizeBytes` and compact `sap_check`/`sap_pr_commit` responses (#178)

### Changed

- chore(core): sync `takt-core v1.4.6`, `sidecar.lock.json`, contracts, and skills bundle `1.4.6`
- chore(scripts): align `scripts/sap-ade/skillsBundle.mjs` forbidden token check with `takt-core` (`node_modules/.bin/abaplint` only)

## [1.4.3] - 2026-12-21 (T3 Code 0.1.16)

### Added

- feat(sap-pr): add `sap.pr.diffFileContents` context and multi-commit merge plan completeness check in sidecar v1.4.5 (#163, #165)
- feat(sap-pr): add `sap.pr.syncBaseline` fallback RPC, safe 3-way auto-sync, and hard block for foreign locks (#167)

### Fixed

- fix(sap-ade): auto-deliver SAP PR reviews via server-side wake reactor with expanded `sap.pr.reviewSubmitted` payload (#166)
- fix(sap-ade): show `STALE_SOURCE` sync banner and classify `open-retry` errors (#167, #169)
- fix(sap-ade): aggregate PR steps across all commits and explain PR diff context expansion errors (#163, #165)
- fix(codex): preserve `runtimePolicy` and MCP servers after `thread/closed` and `toolInfo` (#168)
- fix(transport-status): support alternate `DEV / TEST / PRD` tier identifiers, `lastImport`, and `exported`/`imported` flags (#170)
- fix(sap-ade): preserve compact PR metadata on spill and parse spilled PR envelopes in `SapMcpAppFrame` (#171)
- test(sap-ade): raise cold-import `beforeAll` hook timeout in `sapNotifications.test.ts` to 60s

### Changed

- chore(core): sync `takt-core v1.4.5`, `sidecar.lock.json`, contracts, and skills bundle `1.4.5`

## [1.4.2] - 2026-12-21 (T3 Code 0.1.16)

### Added

- feat(sap-ade): add `release.mjs ship` subcommand and parallel token-free LAN sync (#157)
- feat(sap-ade): add `FakeSAPBackend` with 20 anonymized Golden Wire snapshots and Real-Agent Smoke harness in sidecar v1.4.4 (#160, #162)

### Fixed

- fix(sap-pr): resolve cross-object deps, two-phase `INTERFACE` creation, and schema-aware `pr_reconcile` in sidecar v1.4.4 (#150, #153, #154)
- fix(sap-ade): centralize SAP PR notification wakeups in server-side `SapPrAgentWakeReactor` (#155)
- fix(providers): select latest OpenCode Desktop CLI and diagnose `agy update` failures (#152)
- fix(sap-ade-ui): fix clipping in «Режим отправки» segmented control on narrow screens (#140)
- fix(skills): add anti-sabotage rule and explicit MCP URI for `takt-workflow` in sidecar v1.4.4 (#156, #161)

### Changed

- chore(ci): speed up MR pipeline, move E2E to GitHub Actions, wire 9 SAP tests, and auto-sync skills in `sync-core.mjs` (#96, #157, #158, #159)
- chore(release): bump `sidecar.lock.json` and skills bundle to `takt-core v1.4.4`

## [1.4.1] - 2026-12-21 (T3 Code 0.1.16)

### Fixed

- fix(sap-pr): normalize panel/user review actors to viewer login so approved PRs show «Одобрено» (#120)
- fix(sap-ade): enrich bare class overview method declarations from source in sidecar v1.4.3 (#146)
- fix(sap-pr): extract diff and touchedObjects from `steps[]`, validate step schema, and update PR title/body in sidecar v1.4.3 (#147)
- fix(sap-ade): skip `OWN_TASK_REQUIRED` preflight for `sap_create_transport_task` and make task creation idempotent in sidecar v1.4.3 (#145)
- fix(sap-ade): defer `syntax_arch` for stacked child PRs and deduplicate failed PR check notices (#148)
- fix(sap-ade): restore thread SAP profile switcher for connected remote environments (#149)

### Changed

- chore(release): bump sidecar.lock.json and contracts to takt-core v1.4.3

## [1.4.0] - 2026-12-21 (T3 Code 0.1.16)

### Added

- feat(sap-ade): native SAP PR UI, multi-level reply trees, and unified MCP PR tools (#122)
- feat(sap-ade): thread-scoped SAP profile switcher above branch (#90, #91)
- feat(sap-ade-ui): unified compact class view, shared object primitives, and DDIC table layout (#116, #123)
- feat(sap-ade-ui): SAP ADE settings section S1-S5, profile subpage, and post-publish ATC checks (#113, #115)
- feat(sap-ade): MCP Apps support in OpenCode 2 and minimal interactive MCP App frame (#112, #123)
- feat(sap-ade): deterministic SAP mock server on anonymized fixtures and E2E DDIC definitions (#98)

### Fixed

- fix(sap-ade-ui): initialize default SE16 columns on first query and async document update
- fix(sap-ade-ui): unify PRD labels, draft panel fallback, 380px header overlap, and transport checks (#104, #109, #118)
- fix(sap-ade): thread binding context, PR merge fallback, and transport release status via sidecar v1.4.2
- fix(issue): resolve self-hosted GitLab issues from cross-host origin (#119)

### Changed

- refactor(sap-ade): remove legacy publication panel and drop PR sandbox from v1.4.0 (#122)
- chore(release): bump sidecar.lock.json to 1.4.2 (takt-core v1.4.2)
- chore(ci): split SAP ADE PR E2E across 4 CI shards and add upstream drift guard (#107)
- chore(skills): harden takt skills and standardize GitLab issue templates (#94, #128)

## [1.3.4] - 2026-12-17 (T3 Code 0.1.16)

### Added

- feat(sap-ade-ui): add DDIC definition view and object search row actions

### Fixed

- fix(sap-ade): align legacy cleanup status with temp artifact removal
- fix(sap-ade): address sidecar lock review findings

### Changed

- refactor(sap-ade): move managed skills to takt-* and auto-migrate legacy
- docs(sap-ade): update workflow sync-core source example
- refactor(sap-ade): fetch sidecar binaries on demand from takt-core 1.3.4

## [1.3.3] - 2026-12-17 (T3 Code 0.1.16)

### Added

- feat(sap-ade-ui): add partial-write history card and reconciliation flow (#86)

### Fixed

- fix(sap-ade-ui): unify diff navigation history and remove duplicate back button

### Changed

- chore(sap-ade-core): sync rebuilt sidecar binaries and contracts for v1.3.3
- docs(readme): translate and update README.md in Russian

## [1.3.2] - 2026-12-17 (T3 Code 0.1.16)

### Added

- feat(sap-ade): show open SAP PRs in Pending tab and support sap://pr URIs (#84)

### Fixed

- fix(sap-ade-ui): decouple shared abaplint syncFiles from hover abort and stabilize cold code-nav test
- fix(sap-ade): stabilize web tests, guard ClassOverviewPane, add web-test CI and optimize gates
- fix(sap-ade-ui): заменить подпись кнопки на «Опубликовать в SAP» (#85)
- fix(sap-ade-ui): make SAP status and error banners dismissible and scope-aware
- fix(sap-ade): preserve releaseTag in update metadata for release notes URL (#83)
- fix(sap-ade): push only release tag to github without main
- fix(sap-ade-ui): prevent SE16 filter toolbar from overlapping table rows
- fix(ui): показывать «Подробнее» только при реальном переполнении текста ошибки (#78)

### Changed

- chore(sap-ade-core): sync rebuilt sidecar binaries for v1.3.2
- chore(sap-ade-core): sync sidecar binaries and skills bundle (#84)
- chore(sap-ade): align Takt repo skills with verify.mjs, repo-map, and tiered review (#82)
- ci(ci): exclude non-linux bins, scope s3 cache push and add failure webhook
- chore(sap-ade): add zero-dep worktree setup, verify orchestrator, and local AGENTS.md
- chore(sap-ade): добавить дизайн-скиллы Takt для Figma (#82)
- chore(sap-ade): добавить repo-скиллы Takt (.agents/skills) (#82)

## [1.3.1] - 2026-12-16 (T3 Code 0.1.16)

### Improved

- **Сворачиваемые карточки MCP App (`takt!141`, `takt-core!91`, `#75`):** интерактивные виджеты в ленте чата получили единую рамку `1px`, единственную кнопку «На весь экран» и сворачивание без перезагрузки `iframe`.
- **Навык ABAP 7.02 в локальном режиме (`takt!144`, `takt!149`, `takt-core!93`, `takt-skills!31`, `#77`):** `abap-coding` очищен от внешних CLI-ссылок и материализуется в `.agents/skills/` как в worktree, так и в локальном режиме.

### Fixed

- **Доставка виджетов на Antigravity (`takt-core!97`, `takt!153`, `#75`):** добавлен `resourceUri` в `tools/list` для `sap_table_data` и `sap_dataset_*`, а подавление fallback-карточек приведено к `showWidget === true`.
- **Транспортные задачи и диагностика (`takt!142`, `takt-core!92`, `takt-skills!30`, `#76`):** добавлена preflight-валидация `OPERATION_UNSUPPORTED` с терминальным статусом `failed_preflight` и подсказкой перехода в `SE09`/`SE10`.
- **Стабильность SAP PR, sidecar и E2E (`takt-core!96`, `takt!152`, `takt!154`):** исправлена изоляция списков PR по профилям, обновление вкладки коммитов, startup recovery sidecar и изоляция профилей в E2E.

## [1.3.0] - 2026-12-16 (T3 Code 0.1.16)

### Added

- **Нативные SAP PR (`takt!133`, `takt!134`, `takt!135`, `takt!138`, `takt!139`, `takt-core!85`, `takt-core!88`, `takt-skills!29`):** провайдер SAP PR со стеками зависимостей, фоновым `MergeRunner` (Auto-Reconcile и Auto-Resume), карточкой-якорем в чате, вкладкой `Commits` и покоммитным diff кода, а также настройкой `prWritingStyle` (наследование или отдельный стиль).
- **Отправка отчётов об ошибках (`takt!132`, `takt-skills!28`):** кнопка «Делиться ошибками» с предпросмотром и публикацией через локальный CLI.

### Improved

- **Плоский редизайн и состояния загрузки (`takt!135`, `takt!136`, `takt!137`):** все модули SAP ADE переведены на единые плоские и loading-примитивы; устранены лишние повторные запросы при переключении вкладок; очищены подписи окружений строго под `DEV / TEST / PRD`.
- **Публикация и проверка классов (`takt-core!86`, `takt-core!87`, `takt-core!90`):** ускорен preflight публикации, нормализовано readback-сравнение `CLASS` с сохранением литералов и комментариев, исправлены интеграционные сценарии SAP PR.

### Fixed

- Исправлены правила линтинга `effect-tsgo` для интерфейса отправки ошибок (`takt!132`).

## [1.2.5] - 2026-12-15 (T3 Code 0.1.16)

### Added

- **Интеграции и алиасы типов (`takt!130`, `takt-core!79`, `takt-skills!26`):** сосуществование Jira, GitLab и SAP CTS в `read_issue`/`link_issue`; поддержка алиасов типов SAP (TADIR).
- **Worktree и Diff (`takt-core!81`, `takt!129`):** дедупликация предупреждений о пересечениях в worktree и санитизация итогов транспортного diff.

### Improved

- **Виджеты и чат (`takt-core!79`, `takt!129`, `takt-skills!26`):** opt-in режим `showWidget` для табличных виджетов, очистка авто-сообщений в чате и защита `WHERE`-условий лимитом 72 байт UTF-8.

### Fixed

- **`sap_check` и ревью классов (`takt-core!78`, `takt-core!80`, `takt!128`, `takt-skills!25`):** проверка `sap_check` без открытого транспортного запроса, синхронизация чекпоинтов после подтверждения и исправление работы с частями классов и методами.

## [1.2.4] - 2026-12-15 (T3 Code 0.1.16)

### Added

- **Отзыв и атомарная замена публикаций (`takt-core!74`, `takt!125`, `takt-skills!23`):** сквозная нумерация `PR#N`, бейдж обновления и время в углу карточки; сворачиваемый Markdown-блок «Описание изменений» в Diff SAP и мгновенный режим только для чтения для отозванных и заменённых заявок (`Заменено на PR#2` / `PR#1 отозван агентом`).

### Improved

- **Карточки публикаций и истории (`takt!124`):** удалён раскрываемый блок «Шаги» на активной карточке, скрыты списки ABAP-объектов и метаданные объектов на карточках; обновлён регламент скиллов по `PR#N`, отзыву/замене и описанию изменений.

### Fixed

- **MCP Apps виджеты (`takt-core!75`):** компактные ошибки и распознавание обрезанного вывода во всех 6 виджетах (подсказка и закрытые подробности вместо длинного сырого JSON).
- **Повторная сверка публикаций (`takt-core!76`, `takt!126`):** разблокировка режима «Требуется сверка» для новых заявок — согласован контракт `id`/`name`/транспорта в `reconcileReview`, исправлена классификация RPC и детерминированный отказ, а в баннере сверки отображается конкретная блокирующая заявка и её диагностика.

## [1.2.3] - 2026-12-15 (T3 Code 0.1.16)

### Improved

- **Бенчмарк и скилл `sap-data-explorer` (`takt-core!70`, `takt-core!71`, `takt-skills!22`):** добавлен on-demand A/B бенчмарк-раннер для оценки метрик и крупных выборок; уточнены правила скилла `sap-data-explorer` по `suppressWidget`, `materialize` и работе со значениями доменов.

### Fixed

- **MCP Apps и `sap://`-ссылки (`takt!117`, `takt-core!72`):** открытие `sap://`-ссылок через `ui/open-link` в `table_preview`, `transport_status` и `publish_batch`, исправление авто-высоты inline-виджетов и синхронного выхода из полноэкранного режима, а также fallback привязанного профиля при неоднозначных `?env=` ссылках.
- **CTS-транспорты и `localSource` (`takt-core!73`):** устранение ложного `TRANSPORT_READBACK_MISMATCH` при записи объектов в шапку изменяемого запроса, паритет `dryRun` в `sap_propose_local_changes`, поддержка `localSource` > 24 KiB и корректный код `OPERATION_UNSUPPORTED` для `sap_create_transport_task`.
- **UI Diff-просмотрщика, сайдбара и CI (`takt!118`, `takt!119`, `takt!120`, `takt!121`, `takt!122`):** удаление дублирующего бейджа транспорта в строках тредов сайдбара, устранение наезда элементов в `SapDiffToolbar` на узких экранах, очистка последнего inline-комментария в `SapDiffCodeView`, синхронизация `SapAdePushTopic` и обновление проверки `User-Agent: takt/` в E2E-сценариях.

## [1.2.2] - 2026-12-14 (T3 Code 0.1.16)

### Added

- **Движок сложных выборок и композиции данных (`takt-core!60`, `takt!114`, `takt-skills!21`):** материализация выборок `sap_dataset_query(materialize: true)`, композиция `sap_dataset_compose`, подавление лишнего рендера виджетов (`suppressWidget`), pure-Go экспорт `.xlsx`, lineage в `ui://sap-ade/data-explorer` и отдельный MCP-скилл `sap-data-explorer`.
- **Гибкий ATC-гейт (`takt-core!61`, `takt!116`):** настройка порога (`Выкл / P1 / P2 / P3`) и реакции (`Предупреждение / Блок`) в настройках и синхронизации профилей.
- **Переименование описаний транспортных запросов (`takt-core!57`, `takt!107`):** операция `sap_update_transport_description` и предпросмотр изменения описания в карточке подтверждения.
- **Нативная синхронизация настроек SAP (`takt!113`) и `sap_report_bug` (`takt-core!58`):** панель области видимости, индикатор смешанных настроек, чистый экспорт и инструмент отправки баг-репортов.
- **Поддержка `localSource` для частей пула классов (`takt-core!65`) и идентификация клиента `takt` (`takt-core!67`).**

### Improved

- **Двухскоростной GitLab CI (`takt!115`):** обязательные быстрые проверки `sap-ade:gates` и `sap-ade:test` на MR, ручной запуск `sap-ade:e2e` на MR и автоматический после слияния в `sap-ade/main`.

### Fixed

- **Надёжность батчей и preflight (`takt-core!59`, `takt-core!66`, `takt-core!69`, `takt!108`, `takt!111`):** снятие deadlock для батчей удалённых worktree, атомарное завершение `batch.state`, устранение ложных `Cycle warnings` и `deferredSyntax` при `dependsOn`, автоочистка устаревших карточек публикации и read-only SAP Diff на терминальных батчах.
- **ABAP-форматтер, `sap://` ссылки и диагностика (`takt-core!62`, `takt-core!63`, `takt-core!64`, `takt-core!68`, `takt-skills!20`, `takt!112`):** выравнивание `TYPE` / `OPTIONAL` / `DEFAULT` в `METHODS`, нормализация include-суффиксов и `?env=` в `sap://`, защита от ложно-зелёных прогонов `sap_run_unit_tests`, схема `sap_get_object_versions`.
- **Исправления приёмки `v1.2.1` (`takt!109`, `takt!110`):** открытие DDIC-структур в режиме `STRU` из поиска, удаление дубля `sha256:` и служебных ключей в снимках Settings Sync, открытие SAP-запросов из шапки Issue.

## [1.2.1] - 2026-12-14 (T3 Code 0.1.16)

### Added

- **SAP Data Engine и Data Explorer / Benchmark (`takt-core!50`, `takt-core!53`, `takt-skills!18`, `takt!103`):** анализ индексов и профилирование запросов, интерактивные MCP Apps-виджеты `data-explorer` и `benchmark` и их интеграция в панель SAP.
- **Умное владение при пересечении веток и Zero Human Proxying (`takt-core!51`, `takt!101`):** серверное отслеживание пересечений веток, переходы владения и передача контекста агенту без ручного проксирования.
- **Синхронизация настроек и профилей SAP (`takt-core!52`, `takt!102`):** экспорт и импорт версионированных снимков настроек и ландшафтных профилей `DEV / TEST / PRD` без секретов между машинами.
- **Просмотрщик CTS-запроса по клику на чип (`takt!104`):** быстрое открытие состава и статуса транспортного запроса в правой панели.
- **Поддержка MCP Apps в AntigravityAdapterV2 / ACP (`takt!95`) и анонимизированная телеметрия (`takt-core!54`).**

### Fixed

- **Исправления приёмки `v1.2.0` (`takt-core!55`, `takt!105`):** устранена ошибка `syntax.ts duplicate statement syntax handler` в `abaplintWorker`, исправлено определение DDIC-структур в карточках и отображение кликабельных фреймов стека дампов ST22.
- **Стабильность CI и тестов (`takt!106`, `takt-core!56`, `takt-skills!19`):** синхронизация каталога MCP для `change_package`, детерминированные часы в тестах бенчмарка и структурные проверки бандла скиллов.

## [1.2.0] - 2026-12-14 (T3 Code 0.1.16)

### Added

- **Гибридный Go to Definition и история навигации (`takt!94`):** переход к определению ABAP-символов через `@abaplint/core` Worker и удалённую ADT-навигацию с историей Back/Forward.
- **Outline, Breadcrumbs, SM12 lock badge и локальные DDIC-карточки (`takt!98`):** дерево структуры ABAP-объекта, навигационная цепочка, живой индикатор блокировок SM12 и карточки локальных DDIC-типов.
- **Cross-Env Diff (`DEV / TEST / PRD`) и Hover-расшифровка (`takt-core!48`, `takt!99`):** сравнение исходников между окружениями ландшафта и всплывающие подсказки с сигнатурами, текстами сообщений T100 и `TEXT-xxx`.
- **ABAP Unit UI и кликабельный стек ST22 (`takt-core!48`, `takt!96`):** запуск и просмотр результатов модульных тестов ABAP Unit в панели, а также переход по строкам стека дампов ST22.
- **Управление пакетами (`DEVC`) и публикация (`takt-core!49`, `takt!97`):** диалог смены пакета объекта и предпросмотр публикации с приоритетом `DEVC`.
- **Встроенный редактор описаний класса `DESCRIPTIONS_SUB` (`takt-core!49`, `takt!100`):** просмотр и редактирование описаний методов, параметров и атрибутов класса прямо в «Обзоре класса».
- **Оверлейный прогресс проверки карточки (`takt!93`):** неблокирующий оверлейный индикатор при проверке и обновлении карточки объекта.

### Improved

- **Ускорение CI и релизных пайплайнов (`takt!92`):** оптимизированы GitLab CI и GitHub Actions (кэширование, параллельные сборки и быстрый выпуск дистрибутивов).
- **Отложенная синхронизация `abaplint` Worker (`takt!94`):** файлы синхронизируются в воркер только при первом действии навигации, ускоряя открытие редактора.

## [1.1.0] - 2026-12-13 (T3 Code 0.1.16)

### Added

- **Ландшафтные профили `DEV / TEST / PRD` (`takt-core!41`, `takt!89`):** единый профиль описывает весь SAP-ландшафт с отдельными подключениями и правами для `DEV`, `TEST` и `PRD`, быстрым кросс-окруженческим переключателем в панели и маршрутизацией вызовов по `targetEnv`.
- **Сквозные ATC-проверки (`takt-core!43`, `takt-skills!17`, `takt!88`):** запуск и просмотр результатов ATC прямо в интерфейсе и через интерактивный MCP Apps-виджет, pre-publish гейт перед публикацией и новый скилл `abap-atc-fix` для исправления замечаний.
- **Расширенный поиск и инспектор CTS-запросов (`takt-core!42`, `takt!88`):** поиск своих и чужих транспортных запросов с фильтрами, просмотр состава объектов и зависимостей в единой панели.
- **Zero Human Proxying (`takt!85`):** действия из SAP-интерфейса и выбранный контекст передаются агенту напрямую без ручного копирования в чат.
- **Политика auto-settle и обновление первого треда (`takt!89`):** настройка автоматического подтверждения безопасных операций и мгновенное обновление SAP-панели при открытии первого треда.

### Improved

- **Унификация UI-кита и токенов (`takt!87`):** компоненты, типографика, отступы и панели SAP ADE приведены к единой дизайн-системе в светлой и тёмной темах.
- **Релизный пайплайн Go sidecar и Desktop (`takt-core!39`, `takt!84`):** автоматическая сборка 5 платформенных бинарей sidecar с проверкой версий и прямая загрузка дистрибутивов в Draft Release.

### Fixed

- **Стабильность превью с большим объёмом блокировок (`takt-core!40`):** устранены ложные ошибки `UNVERIFIED_RESULT` при большом `occupancy > 16 КБ` за счёт сохранения `writeState` и ограничения объёма отчёта.
- **Точность ATC, CTS и адаптивность инспектора (`takt-core!44`, `takt!90`):** обеспечена строгая взаимоисключаемость payload в `sap.atc.check` (`objects[]` vs `transportRequest`), дедупликация `E071` и поиск чужих CTS по `query`/владельцу, адаптивная вёрстка узкой панели «Обзора класса».

## [1.0.0] - 2026-12-13 (T3 Code 0.1.16)

### Added

- **Thread Groups и SAP-телеметрия (`!79`):** треды автоматически группируются по Jira и CTS, в Subagents Panel появились SAP-бейджи, локальные блокировки и счётчик подтверждений.
- **Интерактивные MCP Apps-виджеты (`takt-core!36`):** `publish_batch`, `transport_status` и `table_preview` рендерятся как theme-agnostic виджеты в светлой и тёмной теме.
- **Архитектурный контроль (`takt-core!35`, `takt-skills!15`):** схема, пример и проверки `sap-architecture.json` в формате FINOS CALM.
- **Генератор ассетов Takt Docs (`!80`):** воспроизводимая сборка скриншотов реального интерфейса.

### Improved

- **Бренд Takt:** wordmark `Host Grotesk Medium 500` высотой `15px` (`!77`), тема `Takt Classic` (`Sichtbeton Light` / `Basalt Dark`), иконки, установщики и локализация на 11 языках.
- **UI-полиш по Figma (`!78`, `!81`):** единые отступы и состояния панели SAP, чистый Diff-тулбар, аккуратные хунки, inline-комментарии, SE16 и collision radar, карточка подтверждения батча без толстого левого бордера и со свёрнутыми шагами.

### Fixed

- **11 правок приёмки (`!81`):** устранены замечания визуальной приёмки перед `v1.0.0`.
- **Go sidecar (`takt-core!37`):** все 5 платформенных бинарей пересобраны из актуального `takt-core`, релиз больше не уезжает с устаревшим движком.
- **Гейты:** локальные проверки, `test` и `e2e` зелёные, `seam budget` удержан в лимите.

### Upstream Sync

- **T3 Code v0.1.16 (`!76`):** база форка обновлена до стабильного релиза с сохранением минимальных швов SAP ADE.

## [0.13.0] - 2026-12-11 (T3 Code 0.1.15)

### Added

- **Встроенная тема `Takt Classic` (`!74`):** палитры `Sichtbeton Light` и `Basalt Dark` в общей теме, boot-скрипт и `ThemeSettings`, адаптивная ANSI-палитра терминала по яркости и единая подсветка ABAP/Diff через `SapCodeThemeProvider`.
- **Фирменный знак `#6 Takt Miter` (`!74`):** новые иконки, wordmark, favicon, `manifest.webmanifest` и метаданные установщиков; переведены пользовательские строки на 11 языках.
- **Единая линейка репозиториев Takt (`!74`, `takt-core!34`, `takt-skills!14`, `takt-orca-plugin!15`):** обновлены URL в README, `package.json`, Dockerfile, релизных скриптах и документации; `sync-core.mjs` находит и новые (`takt-core`, `takt-orca-plugin`), и прежние локальные каталоги.

### Changed

- **Бренд продукта — Takt:** `productName` теперь `Takt (Beta)` / `Takt (Nightly)`, обновлены README и ссылка на документацию [grigoryshulga.github.io/takt-docs](https://grigoryshulga.github.io/takt-docs/).
- **Совместимость сохранена:** `appId com.t3tools.t3code`, исполняемый файл `t3code`, схема `t3code://`, профили `~/.config/t3code-sap-ade`, формат тегов `sap-ade-v*` и GPR-пакет `t3code-sap-ade` (project `3991`) не менялись, поэтому автообновление клиентов `<= 0.12.1` продолжает работать.
- **`DEFAULT_GITHUB_REPO`** переключён на `grigoryshulga/takt`; upstream-приглашение поставить звезду GitHub в форке отключено.

### Fixed

- **Seam budget и упаковка (`!74`):** runtime-шов удержан на `67/67` строк, `RED_ZONE` сохранена с лимитом `<= 2` строк на три однострочные бренд-правки, добавлен регрессионный тест; `verify-desktop-packaging` проходит.

## [0.12.1] - 2026-12-11 (T3 Code 0.1.15)

### Added

- **ST22 по всем пользователям (`!72`, `sap-ade-core!31`):** список «Дампы» по умолчанию показывает всех пользователей (плейсхолдер «Все пользователи»), добавлен переключатель `Все` / `Мои`, `*` нормализуется в пустой `user`; при пустом фильтре sidecar читает таблицу `SNAP` с разбором `FLIST` TLV как фолбэк.
- **Полные источники в Diff-снимках (`sap-ade-core!32`):** все снимки всегда содержат полные `before`/`after`, старые `.sap-ade-diffs` гидрируются при чтении, поэтому «Полный контекст» доступен всегда.

### Fixed

- **«Раскрыть контекст» больше не блокируется (`!72`):** нормализованы пути (`a/`, `b/`, `./`, `\`), `prevName`, регистр и сопоставление `sources`; добавлен фолбэк `parseDiffFromFile` и восстановление целого файла из одиночного хунка для `new`/`deleted`, при этом частичные modified-диффы без `sources` остаются `isPartial`.
- **Шумные уведомления (`!72`):** `notifySap` показывает тосты только для `tone === "error"`; информационные и успешные сообщения SAP подавлены, реальные сбои переведены на `tone: "error"`.
- **Вёрстка Diff (`!72`):** `data-surface-subheader` перенесён на однострочную шапку тулбара, поэтому счётчик комментариев и строка поиска не наезжают на тело diff.

### Changed

- **Дефолты Diff (`!72`):** режим по умолчанию `Строкой` (unified), боковое дерево файлов скрыто.
- **Баннер `deferred_upstream` (`!72`):** перенесён в нижнюю панель `SapDiffApprovalBar` (и компактную нижнюю полосу без подтверждения), подсказка зависимостей открывается вверх и не обрезается.
- Синхронизированы все 5 платформенных бинарей Go sidecar `sap-ade-sidecar` из `sap-ade-core v0.12.1` (go1.25.14).

## [0.12.0] - 2026-12-10 (T3 Code 0.1.15)

### Added

- **Продолжение батча после сверки (`!70`, `sap-ade-core!30`):** кнопка «Продолжить батч с шага K+1» в окне сверки, `RecoveryReview` (`complete`, `reconciledApplied`, `canResumeAfterReconcile`, `resumeFromStepIndex`) и `RecoveryInspect` + `sap.operations.prepareRemaining` с `recoveryToken`.
- **MCP `sap-ade` для сабагентов Antigravity (`!69`):** адаптер материализует управляемый плагин (`plugin.json` + `mcp_config.json`, атомарная запись токена, права `0600`) в приватном профиле T3 Code, поэтому `invoke_subagent` в Antigravity видит инструменты `sap-ade`; `~/.gemini` не изменяется, ошибки файловой системы не фатальны.
- **Отложенная проверка синтаксиса (`!70`, `sap-ade-core!30`):** общий `DeferredSyntaxBadge` «Отложенная проверка» с зависимостями, однострочный баннер в Diff SAP для батчей с `deferred_upstream` и живая проверка в `jitGate`.
- **Режимы `sap_format` (`sap-ade-core!29`):** `changedOnly` и `lineRanges` для точечного форматирования; скилл `sap-ade-workflow` рекомендует `changedOnly` для legacy-файлов (`sap-workflow-toolkit!13`).

### Fixed

- **Ложный `SUBMISSION_INTERRUPTED` (`sap-ade-core!30`):** до 3 повторных чтений и проверок CTS, сравнение ETag DDIC без учёта регистра, нормализация `INTERFACE` и динамический `timeoutMs` подтверждения `180–600 с` (90 с/шаг) вместо 45 с по умолчанию.
- **`$NEW_TRANSPORT` во всех типах шагов (`sap-ade-core!30`):** подстановка нового запроса работает и в DDIC/lifecycle, и в `sap_check`.
- **Форматирование ABAP (`sap-ade-core!29`):** исправлено выравнивание многострочных вызовов (стек скобок) и Open SQL `SELECT`, устранён ложный `empty_diff` при `createTransport` и создании крупного нового класса.
- **Таймауты подтверждения (`!70`):** `confirmOperationTimeoutMs(stepCount)` применяется во всех вызовах `sap.operations.confirm` и `sap.diff.approve`.

### Changed

- **«Авто-сообщать агенту в чат» включено по умолчанию (`!70`):** значение по умолчанию `true` (`localStorage`), `false` только при явно сохранённом `"0"`.
- Синхронизированы все 5 платформенных бинарей Go sidecar `sap-ade-sidecar` из `sap-ade-core v0.12.0` (go1.25.14).

## [0.11.0] - 2026-12-10 (T3 Code 0.1.15)

### Added

- **Панель SAP в три вкладки (`!67`):** «Ожидающие» (warning-счётчик), «Подтверждённые» (счётчик) и «Сводка»; поиск/инспекция репозитория вынесены в компактную кнопку «Поиск» рядом с «Дампы»; удалён второй этаж вкладок `WorktreeHeader`, сохранена совместимость `navigateWorktreeTab`.
- **Цепочка промежуточных состояний объектов (`!67`, `sap-ade-core!28`):** в «Сводке» вертикальная шкала `Исходная версия → Публикация #1 → … → Текущие правки` с `Diff шага`, «С начала» и «Суммарный Diff», STMS-бейджи `DEV → TEST → PRD` и копирование Markdown.
- **RPC `sap.publications.objectDiff` (`sap-ade-core!28`):** read-only Diff любого перехода состояний и кумулятивный Diff без обращений к SAP; манифест — 119 инструментов; журнал публикаций получает append-only `revisions`, `baselineFiles` и дедупликацию по `operationId` с автоматической миграцией старых баз.
- **Параллельный E2E (`!62`):** три независимых сценария (`sap-ade-workbench`, `sap-ade-repository-diff`, `sap-ade-views-hydration`) с автообнаружением, `--workers 3` и общими хелперами.

### Changed

- **Компактные карточки публикаций (`!67`):** убраны плашки номеров транспортных запросов и предупреждение про Diff до просмотра (одна кнопка «Проверить»), однострочная шапка статуса, имя объекта во всю ширину, компактные действия `ST22` / `Код` / `Объект` / `Diff`, отклонённые записи за переключателем.
- **Фильтрация копий транспортов (`!65`, `sap-ade-core!28`):** `sap.transports.trackerList` и `listIssues` по умолчанию скрывают Transport of Copies (`E070.TRFUNCTION = 'T'` и `COPY`-метки), но возвращают их при явном поиске по ключу или слову `copy`; `trackerGet` / `getIssue` остаются без фильтра, тип `T` подписан как `Transport of Copies`.
- **Гидратация вкладок `sap-view` (`!62`):** фоновое обновление больше не перехватывает фокус, закрытые вкладки не воскресают, события `sap.view.opened` ограничены активным/привязанным worktree.
- Синхронизированы все 5 платформенных бинарей Go sidecar `sap-ade-sidecar` из `sap-ade-core v0.11.0` (go1.25.14).

## [0.10.1] - 2026-12-10 (T3 Code 0.1.15)

### Fixed

- **P0-крэш при раскрытии шагов публикации (`!63`):** шаг со статусом `skipped` от Go sidecar больше не роняет интерфейс `TypeError: Cannot read properties of undefined (reading 'variant')`; статусы шагов и записей публикаций нормализуются, неизвестные значения получают нейтральный бейдж, обращения к `steps` / `blocks` защищены `Array.isArray`.
- **Компоновка «Структуры класса» (`!63`):** колонка методов сужена до `34%` (`min-w-[290px]`, `max-w-[460px]`), жёсткий `max-h-[420px]` у «Исходного кода метода» убран, блок кода растягивается до низа экрана через `flex-1 min-h-0`.

### Changed

- **Ускорение релизного конвейера (`!61`):** GitHub Release публикуется сразу по готовности Windows и Linux, macOS-сборка догружает `.dmg`/`.zip` и macOS-фиды асинхронно через `gh release upload`; добавлены кэши Rust, Electron/`electron-builder` и `pnpm`; на тегах `sap-ade-v*` отключены повторные `gates`/`test`/`e2e` и дублирующая `package-linux` в GitLab CI; `sap-ade:e2e` не запускается на чисто релизных правках (`CHANGELOG.md`, `docs/sap-ade/releases/*`); правило вливания релизных стеков MR зафиксировано в `docs/sap-ade/release-process.md`.
- **Ускорение тегового CI `sap-ade-core` (`sap-ade-core!27`):** `sidecar-go-test` на релизных тегах переведён в `when: manual`, чтобы не повторять 5-платформенный билд, уже прошедший на `main`; `contracts-test` остаётся автоматическим.
- Код Go sidecar не менялся, пересборка платформенных бинарей не требуется.

## [0.10.0] - 2026-12-10 (T3 Code 0.1.15)

### Added

- **Нативные вкладки правой панели (`!52`):** «Обзор класса», «Где используется», «История версий», «Таблица SE16», диагностика ФМ и ABAP Unit открываются нативными вкладками правой панели вместо модальных окон.
- **«История публикаций» (`!53`, `sap-ade-core!22`, `sap-workflow-toolkit!8`):** новая вкладка внутри «Публикации» со сводкой опубликованных/отклонённых операций и копированием готовой Markdown-сводки.
- **Stateless MCP-passthrough (`!54`, `sap-ade-core!23`, `sap-workflow-toolkit!9`):** чистый stateless-прокси `/mcp/{systemId}` с 20 новыми инструментами (`ST22`, `ENHO`, `CDHDR`, `STXH`, `PFCG`, `STMS`, `versions/diff`, интерфейсы RFC/методов и динамический `call_abap` / `execute_function_module`).
- **Бейджи пролива `STMS` (`!56`, `sap-ade-core!25`):** отображение статуса пролива запросов по ландшафту `DEV -> TEST -> PRD` прямо в «Истории публикаций».
- **Строчные комментарии в Diff SAP и `sap_context_pack` (`!56`, `sap-ade-core!25`, `sap-workflow-toolkit!10`):** точечные комментарии по строкам diff с кнопками «На доработку агенту» / «Вставить в поле ввода», а также инструмент пакетного сбора контекста `sap_context_pack`.
- **Вкладки дампа `ST22` (`!56`, `sap-ade-core!25`):** раздел «Дампы» и просмотр дампа `ST22` с кликабельным переходом по стеку прямо в код и отправкой дампа агенту.
- **Режим песочницы с 2-уровневой политикой `commit` (`sap-ade-core!25`, `sap-workflow-toolkit!10`):** разграничение локального черновика и записи в SAP; среды `TEST` / `PRD` и режим `read-only` жёстко закрыты.
- **Нативный источник «Транспортные запросы SAP» на странице «Задачи» (`!57`, `sap-ade-core!25`):** список запросов, фильтры, карточка запроса с объектами `E071` и двусторонняя синхронизация с тредом.

### Changed

- **Переименование среды `QAS` → `TEST` (`!58`, `sap-ade-core!26`, `sap-workflow-toolkit!12`, `sap-ade-orca-plugin!13`):** единая терминология `DEV / TEST / PRD` по всему продукту с тихой обратной совместимостью существующих профилей и конфигов.
- **Вычистка устаревшего потока закрытия задач (`!53`, `sap-ade-core!22`):** удалены «Завершить задачу» и «Итоги SAP-задач» в пользу единой «Истории публикаций».
- **Ускорение GitLab CI — Волна 1 (`!55`, `sap-ade-core!24`, `sap-workflow-toolkit!11`, `sap-ade-orca-plugin!12`):** оптимизированы образы, кэши, матрицы сборок и `workflow:rules` без двойных пайплайнов.
- Синхронизированы все 5 платформенных бинарей Go sidecar `sap-ade-sidecar` из `@sap-ade/core v0.10.0`.

## [0.9.0] - 2026-12-10 (T3 Code 0.1.15)

### Added

- **«Объекты» (`!48`, `sap-ade-core!20`):** кнопка «Посмотреть все изменения» открывает сводный Diff SAP по всем локальным правкам worktree (`sap.local.allDiff`), добавлены быстрые кнопки «Развернуть всё / Свернуть всё» для групп пакетов и списков файлов.
- **«Репозиторий» (`!49`, `sap-ade-core!20`):** просмотр содержимого пакетов `DEVC` с переходом во вложенные подпакеты и объекты через `sap.repository.children`.
- **«Обзор класса» (`!49`):** исходный код выбранного метода теперь сразу отображается под таблицей параметров (`sap.repository.source`) с кэшированием и отменой устаревших запросов.
- **«Публикация» (`!50`, `sap-ade-core!20`):** живой счётчик ожидающих публикаций (`pendingApprovals`) и автоматическое обновление списка по событиям `sap.operations.changed` / `sap.status.changed`.

### Changed

- Раздел «Подтверждения» переименован в **«Публикация»** в UI, статусах Go sidecar, каталоге MCP-инструментов и bundled-скиллах `sap-ade-workflow` / `sap-worktree` (`v4`).
- Синхронизированы все 5 платформенных бинарей Go sidecar `sap-ade-sidecar` из `@sap-ade/core v0.9.0` (`sap-ade-core!20`, `sap-ade-core!21`).

### Fixed

- **Цикл публикации (`!50`, `sap-ade-core!21`):** после подтверждения или отклонения карточка сразу исчезает из списка, открытый Diff SAP закрывается автоматически, а подтверждённые файлы (включая `sap_write_class_blocks` и шаги батча) фиксируются чекпоинтами публикации и перестают висеть в «Объектах» как локально изменённые.
- **Preflight-гейт до очереди (`sap-ade-core!21`):** невалидные планы с неполным diff, ошибками синтаксиса или битыми блоками отклоняются агенту на этапе `Prepare` до постановки карточки в «Публикацию»; предупреждения `cycleWarnings` при валидном diff и синтаксисе остаются предупреждением.

## [0.8.1] - 2026-12-10 (T3 Code 0.1.15)

### Changed

- Синхронизированы все 5 платформенных бинарей Go sidecar `sap-ade-sidecar` из `@sap-ade/core v0.8.1` (`sap-ade-core!19`).
- Сборка `macOS arm64` в релизном пайплайне GitHub Actions переведена в необязательный неблокирующий шаг (`!46`), чтобы очереди Apple-раннеров не задерживали выход сборок Windows и Linux.

### Fixed

- Открытие Diff SAP для пакетных подтверждений (`kind == "batch"`, включая связки `$NEW_TRANSPORT` + `sap_write_class_blocks`) больше не падает с ошибкой `SAP operation arguments must be a JSON object.`: в Go sidecar портированы `OperationsJournal.ReviewDocument` (тёплый и холодный preflight) и `WriteOperationDiffDocument` / `writeBatchDiffDocument` с пошаговыми метаданными, редактированными ханками, `reviewDetails` и предупреждениями.
- Восстановлены контракты подтверждения и управления в Diff SAP: `sap.diff.rendered`, `sap.diff.refresh` и `sap.diff.openSource` возвращают `state: "confirmed"`, `sap.diff.reject` возвращает `state: "dismissed"`, а `sap.diff.approve` и `sap.operations.confirm` корректно передают `reviewDigest`, проверяют provenance-токен и обновляют кэш/события `sap.operations.changed`.

## [0.8.0] - 2026-12-09 (T3 Code 0.1.15)

### Added

- Новый навигационный хаб «Обзор класса» (`#24`): шапка с метаданными и быстрыми переходами в части класса (`LOCALS_DEF`, `LOCALS_IMP`, `MACROS`, `TESTCLASSES`), навигация по суперклассу, классам-наследникам и реализациям интерфейсов (`SEOMETAREL`), раздельные вкладки участников, плотные таблицы атрибутов/типов/событий, поиск, фильтры, сортировка и клавиатурная навигация.
- Единое дерево объектов в worktree (`#19`): локальные правки встроены прямо в иерархию пакетов со статусами `Локально` / `В DEV` / `В DEV + локально`, бейджами изменений (`Новый` / `Изменён` / `Удалён`) и статистикой `+N/-M`; убран дубль счётчика объектов, кнопка обновления перенесена в строку табов.
- Комплексные батч-подтверждения (`#20`, `sap-ade-core#8`): карточка `BatchApprovalCard` отображает многошаговую цепочку с созданием транспортного запроса/задачи шагом 1 и частичным повтором с упавшего шага; закреплена политика _batch-first_ для агентов.
- Мост «SAP-панель → Чат», улучшенный Diff SAP и умный ABAP Unit (`#22`): прокинут `onInsertChatText`, добавлена кнопка «Сообщить агенту →», сверка с SAP/CTS и реальный код ошибки прямо в `Diff SAP`, пост-деплой действия, починены `Ctrl+F`, `j`/`k` и сброс `stale`, добавлен фильтр «Только упавшие» в `AbapUnitPane`.
- Подзадачи CTS с предупреждением «Нет вашей открытой задачи», read-only переключатель системы `DEV ↔ TEST` в `SE16`/Репозитории и `?profile=` в `sap://`, интерактивный `pending`-фидбэк и fallback для устаревших `sap://diff/...`, живые уведомления и кликабельный индикатор здоровья SAP/Bridge (`#23`).
- Поддержка MCP 2025-11-25 (`#14`, `#15`, `sap-ade-core#4`, `#5`, `#10`): `outputSchema`/`structuredContent`, сквозная маршрутизация `resources/*` (3 чистых MCP-скилла: `sap-ade-workflow`, `abap-coding`, `abap-investigation`) и фоновых `tasks/*`, а также улучшения Agent QoL (`anyOf` + field-level ошибки, `detail`+`nextAction`, компактный `sap_operations_catalog`, одноходовый `sap_task_context`, устранение ложных `READBACK_MISMATCH`).
- Сквозной E2E-сценарий SAP ADE (`pnpm run sap-ade:e2e`) с реальным Go sidecar (`#18`).

### Changed

- Полный переход T3Code + SAP ADE на Go-only движок (`#16`): удалён legacy JS-движок и 82 вендорных файла `packages/sap-ade-core/vendor/`, синхронизированы все 5 платформенных бинарей `sap-ade-sidecar` из `@sap-ade/core v0.8.0`.

### Fixed

- Рекурсивная загрузка вложенных подпакетов, пагинация и автообновление дерева объектов после `sap.refreshPackageTransport` (`!44`, поймано на живом staging-прогоне DEV 100).
- Стабилизация Go-адаптера, WebSocket и UI (`#21`, `sap-ade-core#9`): устранена гонка `editor.openSapView`, зависание на ответах >16 МБ, шторм переподключений `/ws/sap-ade`, потеря ответов `mcpStdioBridgeSource` на EOF, утечка `viewRecords` в `editorHost`, потеря `Baseline.Hash/Etag` и плоских полей `sap.ErrorResult`, а также конфликт `arguments` vs `args`.
- Обновление `sap.context` при завершении параллельной автопривязки worktree и развязка таймаута MCP spilling от дедлайна вызова инструмента.

## [0.7.1] - 2026-12-09 (T3 Code 0.1.15)

### Changed

- Синхронизированы все 5 платформенных бинарей Go sidecar из `@sap-ade/core v0.7.1` (backport исправлений `sap-ade-core#7`).

### Fixed

- Профильные SAP-представления («Обзор класса», «Где используется», «Данные/Структура таблицы», «Diff SAP», «История версий») снова открываются в специализированных вьюхах вместо сырого JSON, с предзагрузкой полных данных на Go-движке (`sap-ade-core#7`).
- Дабл-клик по объекту и пункт контекстного меню «Открыть код» снова открывают read-only `.abap`-исходник в редакторе (`sap-ade-core#7`, `#17`).
- Вкладки «Объекты» и «Запросы» в панели SAP загружаются сразу без зависшего скелетона и ручного нажатия «Обновить» (`#17`).
- Починена автоматическая привязка новых worktree к профилю SAP по умолчанию из настроек проекта (`autoAttachWorktrees`, `#17`).
- Фильтр дополнительных типов объектов в поиске по репозиторию переведён на компактный шеврон в одной строке с чипами (`#17`).
- Исправлена ошибка `SAP_JOURNAL_INVALID` на вкладке «Подтверждения»: `SAPBridge.Run` передаёт SHA-256 дайджест `operations.SapPrincipalDigest(spec.User)` вместо сырого логина и корректно распаковывает ответы `sap.operations.*` (`sap-ade-core#7`).

## [0.7.0] - 2026-12-09 (T3 Code 0.1.15)

### Added

- Секция «SAP ADE Settings» в настройках проекта: флаг SAP-репозитория, профиль SAP по умолчанию и автоматическая привязка новых worktree в режимах Go и JS с учётом `environmentId` и защитой существующих/вручную отвязанных worktree (#13).

### Changed

- Синхронизировано ядро `@sap-ade/core` до `v0.7.0` вместе со всеми 5 платформенными бинарями `sap-ade-sidecar`: совмещение локального ABAP-форматера с форматом и порядком методов SAP (#2), поддержка неклассифицированных задач Workbench типа `X/D` (#1) и выравнивание Go `sap.context` / `sap.attachmentOptions` с JS-контрактом (#3).

### Fixed

- Устранена ошибка «Каталог не выбран» и сбой привязки к профилю на `SAP_ADE_ENGINE=go`: нормализация путей `workspaceRoot` в `wt:<hash>`, fail-closed проверка фокуса `readFocusedContext()` и восстановление контекста caller в обратных вызовах Go-хоста (#12).
- Предотвращено падение Diff SAP (`FileDiff: loadDiffFiles is required`) при раскрытии контекста, клике по разделителю ханка или смене режима просмотра на частичных и смешанных диффах (#11).
- Исправлен выбор типа задачи по умолчанию при `create_issue` в русскоязычной Jira Data Center: выбирается «Задача» / `Task` без отката на «Эпик» (#10).

## [0.6.3] - 2026-12-09 (T3 Code 0.1.15)

### Fixed

- Устранён `Broken pipe` (`SIGPIPE` под `set -o pipefail`) в шаге `Select Xcode 26+` workflow `.github/workflows/sap-ade-release.yml`, что разблокировало публикацию GitHub Release и синхронизацию Windows-установщика (`latest.yml`) в GitLab.

## [0.6.2] - 2026-12-09 (T3 Code 0.1.15)

### Changed

- Базовый T3 Code обновлён с `v0.1.14` до `v0.1.15` (523 коммита upstream: `Cmd+Enter`/`Ctrl+Enter`, компактная таблица MCP в Settings -> Tools, автоподключение T3 Connect, Read Aloud, детали диска в треде, приоритет системного `agy` из `PATH`, 61 ускорение и 423 исправления).
- Обновлены базовый тег `v0.1.15`, `pnpm 12.26.0` и изолированный конфиг `scripts/sap-ade/knip.json` в CI.

### Fixed

- Исправлена сборка релиза для **Windows x64** (`scripts/build-desktop-artifact.ts` учитывает верифицированные файлы `resources/server-compile-cache/manifest.json` поверх базового лимита 80 файлов).
- Исправлена сборка релиза для **macOS arm64** (раннер `macos-26` + Xcode 26+ для `AppleSpeechEngine.swift` и переносимый расчёт контрольных сумм в `.github/workflows/sap-ade-release.yml`).

## [0.6.1] - 2026-12-08 (T3 Code 0.1.14)

### Fixed

- Добавлены системные библиотеки Electron (`libnspr4`, `libnss3`, `libgtk-3-0` и др.) в `sap-ade:package-linux` для корректной сборки Linux AppImage и публикации релиза 0.6.x в GitLab GPR.

## [0.6.0] - 2026-12-08 (T3 Code 0.1.14)

### Added

- Поддержка 100% Go-ядра `sap-ade-core v0.6.0` (RFC-0001 v1.0) за флагом `SAP_ADE_ENGINE=go|js` (по умолчанию `js`): двунаправленный `GoHostClient`, динамическая политика RPC (`rpcManifest`), синхронизация `mcpTools` и живое обновление настроек по `sap.settings.changed`.
- Сквозной аудит-лог `audit.jsonl` с маскированием секретов, интерфейс `AuditSink`, монотонные политики сред `DEV`/`QAS`/`PRD` с подтверждением ослаблений и режим `dry-run` превью.
- Context-spilling тяжёлых ответов MCP в `.sap-ade/context/` и ролевые профили каталога инструментов (`read-only`, `abap-author`, `cts-ops`, `full`).

### Fixed

- Устранён ложный `TRANSPORT_CONFLICT` при пуше `TESTCLASSES`, добавлена поддержка локальных частей класса в `sap_propose_local_changes` и исправлено состояние `stale` в Diff SAP.
- Исправлены сборка Linux-пакета (`PATH` для `vp`) и загрузка кэша зависимостей в GitLab GPR (чанки по 50 MiB).

### Changed

- Обновлены все 5 кроссплатформенных Go-бинарей `sap-ade-sidecar` до `v0.6.0` (RFC-0001 v1.0, фикс Issue #7 и сравнение версий истории `toAt`).
- Ускорен CI за счёт sparse-checkout, локального кэша `node_modules` и `--no-isolate`.

## [0.5.0] - 2026-12-08 (T3 Code 0.1.14)

### Added

- **Полноценная интеграция SAP ADE в T3 Code:** панели SAP Worktree, Подтверждения, Репозиторий, Инспектор, Таблица SAP, Операции, Diff SAP и настройки SAP на базе `@sap-ade/core` v0.5.2 и встроенного Go sidecar (`sap-ade-sidecar`) для Linux, macOS и Windows.
- **Интерактивные ссылки и уведомления:** кликабельные `sap://`-ссылки в чате, бейдж CTS-транспортов в боковой панели, сводка подтверждений, глобальные уведомления SAP и быстрый маршрут `/sap/new`.
- **Редизайн навигации и сверка с SAP:** обновлённая навигация по объектам и транспортам, встроенный diff истории версий и вынесенная в отдельный попап структурированная сверка с SAP и CTS.
- **Live-прогресс операций:** отображение статуса выполнения SAP-операций в реальном времени в Diff SAP, Worktree и Операциях.
- **Jira Data Center (PAT):** поддержка корпоративной Jira Data Center, связка с транспортами и хуки закрытия задач, а также встроенная материализация навыка `sap-worktree`.
- **Автообновления и релизный контур:** автообновление Desktop-клиента (Linux AppImage / `.deb` и Windows NSIS) из корпоративного GitLab Generic Package Registry с показом релизных нот, скрипты `release.mjs` / `publish-gitlab-updates.mjs` и экшены в `t3.json`.
- **Локальная установка и регламенты:** установщик для Linux (`install-local-linux.mjs`), автоматическая проверка упаковки и бюджета швов (`check-seam-budget.mjs`), документация [`docs/sap-ade/workflow.md`](docs/sap-ade/workflow.md) и [`docs/sap-ade/release-process.md`](docs/sap-ade/release-process.md).

### Changed

- Флаг `sap_ade` включён по умолчанию в форке (`T3CODE_FEATURE_FLAGS=sap_ade=0` для отключения).
- Хранение секретов SAP переведено на встроенный `ServerSecretStore` T3 Code вместо системного keyring.
- Вкладку «Пакеты» убрали из панели «Репозиторий», упростили визуальный хром карточек и привели интерфейс к нативной дизайн-системе T3 Code.
- Ускорены CI-пайплайны GitLab и GitHub за счёт fastzip-кэша, фильтрованной установки зависимостей и параллельного запуска джоб.

### Fixed

- **Открытие кода методов из обзора класса (#6):** учтены ответы `type=METHOD` и `name=<CLASS>.<METHOD>` в инспекторе и репозитории.
- **Настройки SAP и DPoP-авторизация:** исправлен выбор окружения с SAP ADE (включая режим фонового сервиса), добавлена строгая проверка JSON на `/api/sap-ade/health` и автообновление DPoP-токена с повтором при `401`.
- **Создание подпакетов и DDIC-диагностика:** поддержан `superPackage` в `sap_create_package`, добавлена preflight-проверка вторичных индексов `DD12V`/`DD17V` и проброс деталей `HTTP_400` без маскирования в `unknown`.
- **Diff SAP и подтверждения:** устранена ложная ошибка устаревшего снимка при открытии Diff SAP из Подтверждений, восстановлена вертикальная прокрутка в просмотрщике диффов и исправлено поведение в React StrictMode.
- **Навигация и стабильность:** определения классов корректно открываются в инспекторе, нормализованы интерфейсы в обзоре класса, сохранён активный SAP-контекст при idle GC и устранена утечка при потере фокуса треда.
- **Упаковка и CI:** исправлена упаковка вендоренного `@sap-ade/core` и бинарей `sap-ade-sidecar` в `app.asar`, установка `pnpm` в `node:26-bookworm` без `corepack` и исключения `seam-budget`.
