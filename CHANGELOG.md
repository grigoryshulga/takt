# Changelog

История релизов внутреннего SAP ADE форка T3 Code. Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии следуют [Semantic Versioning](https://semver.org/).

Релизные ноты для окна автообновления Desktop-приложения хранятся по одному файлу на релиз в [`docs/sap-ade/releases/`](docs/sap-ade/releases/).

## [Unreleased]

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
