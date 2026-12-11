# Регламент релизов и автообновлений (Linux + Windows)

Полный цикл публикации новой версии SAP ADE форка T3 Code: от подготовки релизного коммита и патчнотов до автоматического обновления клиентов через корпоративный GitLab Generic Package Registry.

## 1. Архитектура доставки обновлений

```mermaid
flowchart LR
  Dev["Релизный MR<br/>CHANGELOG.md +<br/>docs/sap-ade/releases/X.Y.Z.md"]
  Main["sap-ade/main<br/>+ тег sap-ade-vX.Y.Z-t3.0.1.14"]
  GLCI["GitLab CI (fleeting-common)<br/>Linux AppImage + .deb + latest-linux.yml"]
  GHCI["GitHub Actions (private mirror)<br/>Windows NSIS .exe + latest.yml + Linux/macOS"]
  Pub["publish-gitlab-updates.mjs<br/>инъекция releaseNotes в latest*.yml<br/>+ очистка устаревших файлов"]
  GPRArch["GitLab GPR Archive<br/>t3code-sap-ade/sap-ade-vX.Y.Z-t3.0.1.14"]
  GPRFeed["GitLab GPR Rolling Feed (public in VPN)<br/>t3code-sap-ade/latest"]
  GLRel["GitLab Releases<br/>/-/releases (патчноты + ссылки)"]
  App["T3 Code Desktop (Linux & Windows)<br/>electron-updater -> окно обновления с патчнотами"]

  Dev -->|"MR -> Merge"| Main
  Main -->|"git push origin <tag>"| GLCI
  Main -->|"git push github sap-ade/main <tag>"| GHCI
  GLCI --> Pub
  GHCI -->|"release.mjs sync --wait<br/>(или джоба sync-github-release)"| Pub
  Pub --> GPRArch
  Pub --> GPRFeed
  Pub --> GLRel
  GPRFeed -->|"HTTPS без токена (внутри VPN)"| App
```

### Ключевые параметры контура

| Параметр               | Значение                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitLab-проект          | `gl.sdvor.com/sap-agent-tools/takt` (`project_id = 3991`)                                                                                               |
| Видимость проекта      | `visibility: internal`, `package_registry_access_level: public` (только чтение GPR в VPN)                                                               |
| Rolling URL фида       | `https://gl.sdvor.com/api/v4/projects/3991/packages/generic/t3code-sap-ade/latest` (имя пакета сохранено для совместимости автообновления `<= v0.12.1`) |
| Архив релизов в GPR    | `https://gl.sdvor.com/api/v4/projects/3991/packages/generic/t3code-sap-ade/<release-tag>/`                                                              |
| Поддерживаемые форматы | Linux: `T3-Code-x64.AppImage`, `T3-Code-<ver>-x64.deb`; Windows: `T3-Code-<ver>-x64.exe`                                                                |
| Флаг `sap_ade`         | Включён по умолчанию (`packages/shared/src/FeatureFlags.ts`), отключается `sap_ade=0`                                                                   |

> Почему GitLab Generic Package Registry, а не GitLab Pages: на `gl.sdvor.com` домен `*.glp.sdvor.com` не прописан в корпоративном DNS, тогда как `gl.sdvor.com` с `package_registry_access_level: public` отдаёт файлы по HTTPS внутри VPN без статических токенов на машинах пользователей (при закрытом `internal`-репозитории).

## 2. Версионирование и формат тегов

- **Git-тег и архивная версия в GPR:** `sap-ade-v<MAJOR>.<MINOR>.<PATCH>-t3.<UPSTREAM>`
  Пример: `sap-ade-v0.5.0-t3.0.1.14` (без `+`, т.к. `+` в URL трактуется как пробел).
- **Версия приложения (`--build-version` в `electron-builder`):** чистый SemVer `<MAJOR>.<MINOR>.<PATCH>` (например `0.5.0`).
  - Скрипт `publish-gitlab-updates.mjs --print-build-version <tag>` извлекает `0.5.0` автоматически.
  - Почему без суффикса `-t3.0.1.14`: на стабильном канале `electron-updater` запускается с `allowPrerelease = false` и отбросит любую версию с дефисным prerelease-суффиксом.
  - Каждый следующий релиз обязан строго увеличивать SemVer (`0.5.0` → `0.5.1` → `0.6.0`).

## 3. Формат релизных нот и отображение в T3 Code

Единственный источник правды для патчнотов — файл `docs/sap-ade/releases/<X.Y.Z>.md`, который коммитится в релизном MR вместе с записью в [`CHANGELOG.md`](../../CHANGELOG.md).

При публикации `publish-gitlab-updates.mjs` автоматически встраивает содержимое `docs/sap-ade/releases/<X.Y.Z>.md` в поля `releaseName` и `releaseNotes` внутри `latest-linux.yml` и `latest.yml`, а также публикует эти же ноты в GitLab Release и GitHub Release.

Desktop-приложение (`apps/desktop/src/updates/releaseNotes.ts`) разбирает этот Markdown в нативный виджет обновления:

```markdown
**v0.5.0** · 4 изменения (T3 Code 0.1.14)

- **Автообновления из GitLab.** Desktop-клиент на Linux и Windows теперь проверяет и скачивает новые версии с корпоративного GitLab.
- **SAP ADE включён по умолчанию.** При запуске установленного приложения больше не нужно вручную задавать `T3CODE_FEATURE_FLAGS=sap_ade`.

### Plus 2 more bug fixes.

<details>
<summary>Full changelog</summary>

- `abc1234` feat(sap-ade): настроить автообновление из GitLab GPR
- `def5678` fix(sap-ade-ui): восстановить вертикальную прокрутку в diff viewer

</details>
```

Правила оформления `docs/sap-ade/releases/<X.Y.Z>.md`:

- **Язык:** все описания изменений пишутся **на русском языке**.
- **Первая строка** (`**vX.Y.Z** · ...`) — попадает в заголовок/статистику поповера обновлений (префикс `**vX.Y.Z** · ` обязателен для парсера).
- **Буллеты (`- **Короткое название.** Одно понятное предложение.`)** — максимум 7 пунктов, языком пользователя (что заработало/появилось, без внутренних деталей реализации).
- **`### Plus N more bug fixes.`** (опционально) — служебный префикс парсера `releaseNotes.ts` для компактного счётчика остальных мелких фиксов внизу поповера.
- **`<details><summary>Full changelog</summary>...</details>`** — точный маркер парсера `releaseNotes.ts`: скрывается в поповере обновлений, но полностью виден в GitLab Releases и GitHub Releases.

## 4. Проектные экшены в T3 Code (`t3.json`)

Все шаги релиза вынесены в меню Actions проекта T3 Code ([`t3.json`](../../t3.json)):

| Экшен в T3 Code                   | Команда                                        | Что делает                                                                |
| --------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------- |
| `SAP ADE: Checks`                 | тесты + packaging + lint                       | Быстрая локальная проверка перед MR                                       |
| `SAP ADE: Release Status`         | `node scripts/sap-ade/release.mjs status`      | Показывает теги, коммиты с последнего релиза и живые `latest*.yml` из GPR |
| `SAP ADE: Prepare Release`        | `node scripts/sap-ade/release.mjs prepare`     | Создаёт ветку `release/...`, черновик `releases/<ver>.md` и `CHANGELOG`   |
| `SAP ADE: Tag & Trigger Builds`   | `node scripts/sap-ade/release.mjs tag`         | Ставит аннотированный тег на `sap-ade/main`, пушит в `origin` и `github`  |
| `SAP ADE: Sync Release to GitLab` | `node scripts/sap-ade/release.mjs sync --wait` | Ждёт GitHub Release (Windows), заливает в GitLab GPR + `latest` + Release |

Все команды `release.mjs` работают как **интерактивно** (при запуске из T3 Code Actions), так и **неинтерактивно** (с флагами `--version`, `--tag`, `--yes`, `--dry-run`).

## 5. Пошаговый регламент выпуска релиза

### Шаг 1. Подготовить релизный MR

Запустите экшен **`SAP ADE: Prepare Release`** (или вручную):

```sh
git checkout sap-ade/main && git pull origin sap-ade/main
node scripts/sap-ade/release.mjs prepare --version 0.5.0
```

Что произойдёт:

- создастся ветка `release/sap-ade-v0.5.0-t3.0.1.14`;
- сгенерируется черновик `docs/sap-ade/releases/0.5.0.md` по коммитам с предыдущего релиза;
- добавится секция `## [0.5.0]` в `CHANGELOG.md`.

### Шаг 2. Вычитать патчноты и закоммитить релизный коммит

Отредактируйте `docs/sap-ade/releases/0.5.0.md` и `CHANGELOG.md` так, чтобы highlights были понятны пользователям, проверьте локально и откройте Release MR (по шаблону `pr`):

```sh
git add CHANGELOG.md docs/sap-ade/releases/0.5.0.md
git commit -m "chore(release): sap-ade-v0.5.0-t3.0.1.14"
git push -u origin HEAD
glab mr create --target-branch sap-ade/main --remove-source-branch --fill
```

Дождитесь зелёного CI и смержите Release MR в `sap-ade/main`.

### Правило для релизных стеков из нескольких зависимых MR

Если релизная пачка состоит из нескольких зависимых MR (например, 3–6 MR подряд):

- вливайте их **единой интеграционной веткой** (1 прогон CI на `sap-ade/main` / `main`), **либо**
- передавайте `[ci skip]` / `-o ci.skip` на промежуточные мержи и оставляйте полный прогон `main`-пайплайна только на финальном коммите стека.

Это исключает серию отменяемых `main`-пайплайнов и экономит минуты fleeting-раннеров.

### Шаг 3. Поставить тег и запустить сборки Linux + Windows

Переключитесь на обновлённый `sap-ade/main` и запустите экшен **`SAP ADE: Tag & Trigger Builds`** (или вручную):

```sh
git checkout sap-ade/main && git pull origin sap-ade/main
node scripts/sap-ade/release.mjs tag --version 0.5.0
```

Скрипт проверит, что:

- рабочее дерево чистое и `HEAD` совпадает с `origin/sap-ade/main`;
- файл `docs/sap-ade/releases/0.5.0.md` существует;
- создаст аннотированный тег `sap-ade-v0.5.0-t3.0.1.14` и запушит его в `origin` и `github`. Основные сборки Windows (`.exe`) и Linux (`AppImage`, `.deb`) идут в GitHub Actions (`SAP ADE Release`, без повторного блокирующего `gates`), а опциональная macOS arm64 догружается в опубликованный релиз асинхронно. В GitLab на тегах `sap-ade-v*` автоматические дубли `gates`/`test`/`e2e`/`package-linux` отключены (ручные фоллбэки доступны кнопкой).

### Шаг 4. Синхронизировать Windows-сборку в GitLab GPR

Запустите экшен **`SAP ADE: Sync Release to GitLab`** (или вручную из VPN):

```sh
node scripts/sap-ade/release.mjs sync --tag sap-ade-v0.5.0-t3.0.1.14 --wait
```

Альтернатива без локальной машины: если в GitLab CI/CD Variables задан masked `GH_TOKEN` (read-only к `grigoryshulga/takt`), достаточно нажать Play на ручной джобе `sap-ade:sync-github-release` в пайплайне тега.

Что делает синк:

1. Скачивает артефакты релиза с GitHub.
2. Встраивает `releaseName` и `releaseNotes` из `docs/sap-ade/releases/0.5.0.md` в `latest.yml` и `latest-linux.yml`.
3. Сначала загружает бинари и `.blockmap`, затем манифесты `latest*.yml` (без окна 404 для клиентов).
4. Удаляет старые дубликаты и устаревшие файлы из `latest` только для обновлённых платформ.
5. Создаёт или обновляет GitLab Release с патчнотами и прямыми ссылками на установщики.

### Шаг 5. Проверить живой фид

Запустите экшен **`SAP ADE: Release Status`** (`node scripts/sap-ade/release.mjs status`) и убедитесь, что:

- `latest-linux.yml` и `latest.yml` отдают нужную версию `v0.5.0` и `releaseNotes=yes`;
- на странице `https://gl.sdvor.com/sap-agent-tools/takt/-/releases` отображается новый релиз с патчнотами и ссылками.

## 6. Откат проблемного релиза

1. Определите последний стабильный тег, например `sap-ade-v0.5.0-t3.0.1.14`.
2. Переопубликуйте его артефакты в rolling-канал `latest` (клиенты на старой версии перестанут видеть битый релиз):
   ```sh
   node scripts/sap-ade/publish-gitlab-updates.mjs --from-github-release sap-ade-v0.5.0-t3.0.1.14 --release-tag sap-ade-v0.5.0-t3.0.1.14
   ```
3. Если пользователи уже обновились на проблемную версию `0.5.1`, выпустите hotfix-релиз `0.5.2` (автоапдейтер `electron-updater` по умолчанию не делает даунгрейд без явного переключения канала).

## 7. Частые проблемы и диагностика

- **`electron-updater` не видит новую версию:** проверьте `node scripts/sap-ade/release.mjs status` — версия в `latest*.yml` должна быть строго больше текущей по SemVer и не содержать prerelease-суффикса.
- **HTTP 401 при проверке обновлений:** убедитесь, что на проекте `3991` включено `package_registry_access_level: public` (проверка: `curl -I https://gl.sdvor.com/api/v4/projects/3991/packages/generic/t3code-sap-ade/latest/latest-linux.yml`).
- **На Linux статус «Automatic updates on Linux require the AppImage or the .deb package»:** установлена распакованная сборка (`install-local-linux.mjs`) вместо `.AppImage` / `.deb`, либо в окружении осталась переменная `T3CODE_DISABLE_AUTO_UPDATE=true`.
- **В окне обновления не показываются патчноты:** проверьте наличие `releaseName` и `releaseNotes` в `latest*.yml` (`release.mjs status` показывает `releaseNotes=yes/no`).
