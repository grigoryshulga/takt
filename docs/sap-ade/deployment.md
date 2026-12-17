# Развёртывание SAP ADE форка T3 Code

Практический runbook: где лежат репозитории и артефакты, как лицензировать форк,
как синхронизировать ядро, как впервые разместить проект на корпоративном
GitLab, как собрать и установить приложение на Linux/Arch и как обновляться.

См. также:

- [Порядок работы с репозиторием (MR, шаблон `pr`, Conventional Commits)](./workflow.md)
- [Регламент релизов, релизных нот и автообновлений (Linux + Windows)](./release-process.md)

> SAP ADE — **неофициальный внутренний форк** на исходном коде T3 Code. Он не
> связан с T3 Tools, Inc. и не поддерживается ими. См. [`TRADEMARK.md`](../../TRADEMARK.md).

## Топология

```mermaid
flowchart LR
  subgraph Upstream
    T3["github.com/pingdotgg/t3code<br/>upstream (fetch-only)"]
  end

  subgraph Corporate["Корпоративный GitLab gl.sdvor.com/sap-agent-tools"]
    Core["takt-core<br/>@sap-ade/core + embedded Go sidecar + bin/"]
    Fork["takt<br/>origin / sap-ade/main"]
    Plugin["takt-orca-plugin<br/>Orca host adapter"]
    Toolkit["takt-skills<br/>ABAP skills + ABAP 7.02 formatter + abaplint"]
  end

  subgraph MirrorGroup["GitHub (multi-OS CI)"]
    Mirror["github.com/grigoryshulga/takt<br/>PRIVATE mirror"]
  end

  subgraph Machine["Рабочая машина"]
    Install["~/.local/share/t3code-sap-ade/app<br/>~/.local/bin/t3code-sap-ade"]
  end

  T3 -->|"sync-upstream.mjs --tag v0.1.X"| Fork
  Core -->|"sync-core.mjs --source ../sap-ade-core"| Fork
  Core -->|"sync"| Plugin
  Fork -->|"push"| Mirror
  Fork -->|"install-local-linux.mjs"| Install
```

## 1. Карта размещения репозиториев и артефактов

| Роль                         | URL                                                                | Remote                    | Ветка / теги                                                          |
| ---------------------------- | ------------------------------------------------------------------ | ------------------------- | --------------------------------------------------------------------- |
| Основной форк T3 Code (Takt) | `ssh://git@gl.sdvor.com:1251/sap-agent-tools/takt.git`             | `origin`                  | `sap-ade/main`, теги `sap-ade-v*` + базовый upstream-тег `v0.1.15`    |
| Upstream T3 Code             | `https://github.com/pingdotgg/t3code.git`                          | `upstream` (только fetch) | релизные теги `v0.1.X` (`push` отключён: `DISABLED`)                  |
| Ядро + встроенный Go-sidecar | `ssh://git@gl.sdvor.com:1251/sap-agent-tools/takt-core.git`        | отдельный checkout        | `main`, теги `v*` (`src/`, `sidecar/`, `bin/`)                        |
| Orca-плагин                  | `ssh://git@gl.sdvor.com:1251/sap-agent-tools/takt-orca-plugin.git` | отдельный checkout        | `master`, адаптер для Orca                                            |
| Скиллы, форматтер и линтер   | `ssh://git@gl.sdvor.com:1251/sap-agent-tools/takt-skills.git`      | отдельный checkout        | `main`, теги `v*` (MCP-скиллы, `abap_formatter`, `abaplint` v702)     |
| Приватное зеркало GitHub     | `git@github.com:grigoryshulga/takt.git` (PRIVATE)                  | `github`                  | `sap-ade/main`, `v0.1.15` (только ради Linux/macOS/Windows CI-сборок) |

Ключевые факты:

- `origin` указывает на `gl.sdvor.com/sap-agent-tools/takt`, `github` — на приватное зеркало `github.com/grigoryshulga/takt`, а push в `upstream` отключён (`git remote set-url --push upstream DISABLED`).
- Базовый upstream-тег для seam-budget — `v0.1.14` (он же `SAP_ADE_BASE_TAG`).
  CI обязан иметь этот тег в истории, иначе `check-seam-budget.mjs` падает.
- Схема релизных тегов: `sap-ade-v<sap>-t3-<upstream>`, например
  `sap-ade-v0.5.0+t3-0.1.14`. Для URL и версий GitLab Generic Package Registry
  **используйте безопасный вариант** `sap-ade-v0.5.0-t3.0.1.14`: `+` в URL
  трактуется как пробел, а точки в версии пакета допустимы.

### Архитектура ядра (`sap-ade-core`) и потребление хостами

`@sap-ade/core` — host-agnostic домен (worktree, журнал подтверждений записи
ADR-0003, MCP-инструменты, `ui-models`) вместе со встроенным Go-sidecar
(`sidecar/` + 3 целевых бинаря `linux-x64`, `win32-x64`, `darwin-arm64`).
Go-sidecar **не является** самостоятельным продуктом и живёт исключительно
внутри `sap-ade-core`.

Хосты (`t3code-sap-ade` и `sap-ade-orca-plugin`) потребляют `sap-ade-core`
через воспроизводимый вендоринг контрактов, скиллов и `sidecar.lock.json`:

```sh
node scripts/sap-ade/sync-core.mjs --source ../sap-ade-core
node scripts/sap-ade/sync-core.mjs --source ../sap-ade-core --check
node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64 --source auto
```

Бинари в Git не коммитятся: `ensure-sidecar.mjs` достаёт один нужный таргет из
кэша, GitLab GPR, GitHub Release или собирает локально.

Приватное GitHub-зеркало нужно **только** ради много-ОС GitHub Actions
(macOS/Windows/Linux). `sap-ade-core`, `sap-ade-orca-plugin` и
`sap-workflow-toolkit` никогда не публикуются публично.

## 2. Лицензирование и `TRADEMARK.md`

- Исходный код — MIT: `LICENSE`, `packages/sap-ade-*/LICENSE`, плюс метаданные
  `"license": "MIT"` и `repository`, которые читает
  `thirdPartyLicensesPlugin` при сборке web. Это проверяет
  `node scripts/sap-ade/verify-desktop-packaging.mjs --json`.
- `TRADEMARK.md` покрывает только исходники, не бренд. Для внутренней
  дистрибуции обязательно:
  - явное указание, что сборка неофициальная;
  - автообновления направлены **только** на внутренний фид GitLab (`T3CODE_DESKTOP_UPDATE_URL`, не на upstream GitHub `pingdotgg/t3code`), а в локальных `linux-unpacked` лаунчерах остаётся `T3CODE_DISABLE_AUTO_UPDATE="true"`;
  - собственные иконка (`T3 + SAP`) и имена лаунчеров — не официальный брендинг
    T3 Code;
  - при любой публикации — полный ребрендинг и заметная пометка «unofficial».
- `repository.url` в `packages/sap-ade-{core,t3-adapter,ui}/package.json` указывает на `https://gl.sdvor.com/sap-agent-tools/takt`.

## 3. Сборка Go-sidecar в `takt-core` и синхронизация ядра

Публикация 3 целевых бинарей (`linux-x64`, `win32-x64`, `darwin-arm64`)
выполняется в `../takt-core`; локально собирается 1 таргет:

```sh
cd ../takt-core
node scripts/build-sidecar.mjs --target linux-x64 --out-dir bin
```

Перенос в форк (контракты, скиллы и `sidecar.lock.json`) и локальная
материализация одного бинаря:

```sh
cd /path/to/t3code-sap-ade
node scripts/sap-ade/sync-core.mjs --source ../sap-ade-core
node scripts/sap-ade/sync-core.mjs --source ../sap-ade-core --check
node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64 --source local-build --core-dir ../takt-core
```

`--check` завершается ненулевым кодом при расхождении, не записывая файлы.

## 4. Первичное размещение (выполняет пользователь после подтверждения)

### Шаг 0. VPN и доступ

`gl.sdvor.com` резолвится только через корпоративный DNS/VPN. Вне VPN
`glab auth status` падает на сети — это ожидаемо, а не проблема токена.

```sh
glab auth status
ssh -T -p 1251 git@gl.sdvor.com
```

### Шаг 1. Создать репозиторий и настроить remotes

```sh
# создать проект sap-agent-tools/takt в gl.sdvor.com (UI или glab)
git remote add origin ssh://git@gl.sdvor.com:1251/sap-agent-tools/takt.git
git remote set-url --push upstream DISABLED

git push -u origin sap-ade/main
git push origin v0.1.14   # обязателен для seam-budget gate
```

### Шаг 2. Защита, доступ к Package Registry и runner

- Видимость проекта: `visibility: internal`, а для Package Registry включён
  `package_registry_access_level: public` (_Allow anyone to pull from Package
  Registry_) — код остаётся закрытым внутри организации, а `electron-updater`
  может скачивать обновления внутри корп. VPN без статического токена.
- Protected branch: `sap-ade/main` (никаких прямых push, только MR).
- Protected tags: `sap-ade-v*`.
- GitLab Runner: тег `$LINUX_RUNNER_TAG` (`common` — `fleeting-common` Docker
  executor на `gl.sdvor.com`). Переменные `NODE_IMAGE`, `SAP_ADE_BASE_TAG`,
  `T3CODE_DESKTOP_UPDATE_URL` можно переопределить в Settings → CI/CD → Variables.
- Никаких статических токенов для GitLab: публикация в Generic Package Registry
  идёт через `${CI_JOB_TOKEN}`. Для автоматического синка Windows-сборок из
  приватного GitHub-зеркала джобой `sap-ade:sync-github-release` можно задать
  masked-переменную `GH_TOKEN` (или запускать синк локально из VPN).

### Шаг 3 (опция). Приватное зеркало GitHub

Нужно только для matrix-сборок GitHub Actions под macOS/Windows.

```sh
gh repo create grigoryshulga/takt --private
git remote add github git@github.com:grigoryshulga/takt.git
git push github sap-ade/main
git push github v0.1.14
```

### Шаг 4. Выпуск релиза и автообновления (Linux + Windows)

Автообновления Desktop-клиента настроены на rolling-фид `latest` в GitLab Generic Package Registry:

```text
https://gl.sdvor.com/api/v4/projects/3991/packages/generic/t3code-sap-ade/latest
```

При сборке по тегу `sap-ade-v0.5.0-t3.0.1.14` из тега автоматически извлекается чистый SemVer (`0.5.0`, без prerelease-суффикса), который передаётся в `--build-version`, а в `resources/app-update.yml` вшивается `provider: generic` с указанным URL. Флаг `sap_ade` включён в форке по умолчанию (при необходимости отключается через `T3CODE_FEATURE_FLAGS=sap_ade=0`).

Порядок релиза:

```sh
git tag sap-ade-v0.5.0-t3.0.1.14
git push origin sap-ade-v0.5.0-t3.0.1.14   # собирает Linux (AppImage + .deb) и публикует в GitLab GPR + latest
git push github sap-ade-v0.5.0-t3.0.1.14   # собирает Windows (NSIS .exe + latest.yml) + Linux + macOS
```

После завершения GitHub Release перенесите Windows-артефакты (и остальные платформы) в GitLab GPR и фид `latest`:

- **Локально из VPN** (использует `gh` и `glab` из keyring):
  ```sh
  node scripts/sap-ade/publish-gitlab-updates.mjs --from-github-release sap-ade-v0.5.0-t3.0.1.14
  ```
- **Либо в GitLab CI:** запустить ручную джобу `sap-ade:sync-github-release` на пайплайне тега (требует переменную `GH_TOKEN` в GitLab CI/CD Variables).

Скрипт `publish-gitlab-updates.mjs` сначала загружает бинари и `.blockmap`, затем обновляет `latest-linux.yml` / `latest.yml`, после чего удаляет устаревшие файлы только для обновлённой платформы (публикация Linux не затирает Windows `latest.yml`, и наоборот).

> На Linux автообновление работает для **AppImage** (`T3-Code-x64.AppImage`) и **`.deb`**, на Windows — для **NSIS `.exe`**. Локальная распакованная установка (`install-local-linux.mjs`) по-прежнему держит `T3CODE_DISABLE_AUTO_UPDATE=true`, т.к. `linux-unpacked` не поддерживает самообновление.

## 5. Локальная сборка и установка на Linux / Arch Linux

```sh
mkdir -p /var/tmp/sap-testtmp
export TMPDIR=/var/tmp/sap-testtmp

node scripts/sap-ade/install-local-linux.mjs --dry-run --json
node scripts/sap-ade/install-local-linux.mjs --profile shared
node scripts/sap-ade/install-local-linux.mjs --profile isolated
node scripts/sap-ade/install-local-linux.mjs --skip-build          # переиспользовать dist
node scripts/sap-ade/install-local-linux.mjs --prebuilt-dir /path/to/linux-unpacked
node scripts/sap-ade/install-local-linux.mjs --uninstall
```

Что появляется:

- `~/.local/bin/t3code-sap-ade` — desktop-лаунчер;
- `~/.local/bin/t3-sap-ade` — CLI-сервер;
- `~/.local/share/applications/t3code-sap-ade.desktop` — пункт меню;
- `~/.local/share/icons/hicolor/.../t3code-sap-ade.{svg,png}` — иконка `T3 + SAP`;
- `~/.local/share/t3code-sap-ade/app` — payload, `install-manifest.json` рядом.

Профили:

- `shared` использует `~/.t3` и обычный запуск `t3code`.
- `isolated` использует `~/.t3-sap-ade` и
  `--user-data-dir=~/.config/t3code-sap-ade`.

Оба лаунчера выставляют `T3CODE_FEATURE_FLAGS=sap_ade` (без дублей) и
`T3CODE_DISABLE_AUTO_UPDATE=true`. `--uninstall` удаляет только установленные
файлы и **сохраняет** `~/.t3`, `~/.t3-sap-ade`, `~/.config/t3code-sap-ade`.

### Arch Linux: glibc > 2.39

Upstream задаёт build ceiling `2.39` в `scripts/linux-glibc.ts`. На Arch с
glibc 2.44 сборка падает **после** того, как staging уже готов. Скрипт
распознаёт это точное сообщение (`exceeding build ceiling 2.39`), находит
staged-каталог, повторно валидирует payload upstream-функцией, проверяет
`readelf`-требования каждого ELF против host glibc и ставит сборку. В отчёте
появляется `glibcHostRecovery: { applied, hostGlibc, maxRequiredGlibc, buildCeiling }`.

Такая сборка **не переносима** на более старые дистрибутивы. Портативные сборки
для команды даёт CI на Ubuntu 24.04 (`--target AppImage`).

### Дистрибуция на машины команды (Linux / macOS / Windows)

Базовый канал доставки для команды (без поддержки сторонних пакетных репозиториев
вроде Homebrew Tap или Scoop Bucket):

- **CI-релизы** (`.gitlab-ci.yml` / `.github/workflows/sap-ade-release.yml`)
  собирают готовые установщики: Linux `.AppImage` + `.deb`, macOS `.dmg`,
  Windows NSIS `.exe` и файл `SHA256SUMS.txt`.
- **Локальный Linux-установщик из исходников:** `scripts/sap-ade/install-local-linux.mjs`.
- **Следующий шаг для one-line установки релизов:** универсальные `install.sh`
  (Linux + macOS: загрузка артефакта по ОС/архитектуре, проверка SHA-256,
  установка лаунчеров и снятие `com.apple.quarantine` при отсутствии Apple
  notarization) и `install.ps1` (Windows: загрузка и запуск NSIS `.exe`).
- **Нюанс подписи ОС:** Linux не требует подписи; на macOS без Apple Developer ID
  понадобится снятие quarantine; на Windows без подписи SmartScreen покажет
  предупреждение (при наличии корпоративного CA через GPO можно подписать им).

## 6. CI/CD и регламент обновлений

| Файл                                    | Назначение                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `.gitlab-ci.yml`                        | Корпоративный пайплайн: `gates` → `test` → `package` → `release`, Generic Package Registry через `CI_JOB_TOKEN`. |
| `.github/workflows/sap-ade-ci.yml`      | Изолированный GitHub CI для веток `sap-ade/**`: seam-budget, packaging, тесты, typecheck, lint/fmt, knip.        |
| `.github/workflows/sap-ade-release.yml` | Обязательная матрица Linux/Windows + опциональный best-effort macOS arm64, `SHA256SUMS-*`, GitHub Release.       |

### Регулярный sync upstream

```sh
node scripts/sap-ade/sync-upstream.mjs --tag v0.1.X --dry-run
node scripts/sap-ade/sync-upstream.mjs --tag v0.1.X
```

После успешного sync обновите `SAP_ADE_BASE_TAG` в `.gitlab-ci.yml` (и
upstream-тег в GitHub workflows, если он там задан) на новый `v0.1.X`.

### Rollback

- Скрипт sync печатает backup-ref `refs/sap-ade-backups/pre-sync-<timestamp>`.
  Восстановление:
  ```sh
  git reset --hard refs/sap-ade-backups/pre-sync-<timestamp>
  ```
- Полный список: `git for-each-ref refs/sap-ade-backups/`.
- Локальная установка: `node scripts/sap-ade/install-local-linux.mjs --uninstall`,
  затем установить предыдущую сборку через `--prebuilt-dir`.
- Откат тега/релиза: удалить тег и пересоздать его на предыдущем коммите,
  либо оставить предыдущий тег `sap-ade-v*` как действующий.
