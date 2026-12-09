# Changelog

История релизов внутреннего SAP ADE форка T3 Code. Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии следуют [Semantic Versioning](https://semver.org/).

Релизные ноты для окна автообновления Desktop-приложения хранятся по одному файлу на релиз в [`docs/sap-ade/releases/`](docs/sap-ade/releases/).

## [Unreleased]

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
