# Порядок работы с репозиторием (`takt`)

Единые правила разработки, ревью, оркестрации в T3 Code и интеграции изменений в форке `gl.sdvor.com/agents/sap-ade/takt`.

См. также:

- [Регламент релизов и автообновлений](./release-process.md)
- [Топология, первичное развёртывание и локальная установка](./deployment.md)
- [Справочник скриптов `scripts/sap-ade`](./../../scripts/sap-ade/README.md)

## 1. Главные принципы

1. **Рабочий язык — русский.** Задачи в GitLab Issues, заголовки и описания MR, релизные ноты (`docs/sap-ade/releases/<X.Y.Z>.md`), `CHANGELOG.md` и документация форка (`docs/sap-ade/`) ведутся **на русском языке**. Префиксы Conventional Commits (`feat(sap-ade):`, `fix(sap-ade-ui):`), идентификаторы кода, команды и технические маркеры парсеров (`<summary>Full changelog</summary>`) остаются на английском.
2. **Единый трекер задач — GitLab Issues (`agents/sap-ade/takt`).** Все задачи, баги, фичи и планы по всем активным репозиториям (`takt-core`, `takt`, `takt-docs`) ведутся в [GitLab Issues проекта `takt`](https://gl.sdvor.com/agents/sap-ade/takt/-/issues) с метками `area::*` и Group Milestones `vX.Y.Z`. Прежние отдельные репозитории `takt-skills` и `takt-orca-plugin` выведены из активного контура — встроенные ABAP-скиллы живут внутри `takt-core/sidecar/internal/agentmcp/skillsbundle`.
3. **Только через Merge Request.** Ветка `main` защищена — прямые push в неё запрещены. Любые изменения (фичи, фиксы, документация, релизные коммиты, синхронизация ядра/upstream) попадают в `main` исключительно через MR в корпоративном GitLab.
4. **Один MR — одна задача.** Не смешивайте функциональные изменения с релизным коммитом, обновлением upstream или вендорингом `@sap-ade/core` без необходимости (исключение: синхронизация `sync-core` + `sync-skills` внутри профильного fix/feat MR).
5. **Релиз — отдельный коммит и отдельный MR.** Подготовка релиза (`CHANGELOG.md` + `docs/sap-ade/releases/<X.Y.Z>.md`) оформляется отдельным MR `release/sap-ade-v<X.Y.Z>-t3.<upstream>` с коммитом `chore(release): ...`, после слияния которого ставится тег на `main`.
6. **Минимальный дифф в upstream-файлах.** Логика SAP ADE живёт в `packages/sap-ade-*`, `scripts/sap-ade/`, `docs/sap-ade/`, `.agents/skills/`, а точки интеграции в upstream-коде (швы) держатся минимальными и контролируются `check-seam-budget.mjs` и `check-upstream-drift.mjs`.

## 2. Ведение задач (GitLab Issues)

- **Источник задач:** `gl.sdvor.com/agents/sap-ade/takt/-/issues` (`glab issue list`, `glab issue create`, `glab issue view <id>`).
- **Шаблоны задач:** [`.gitlab/issue_templates/Bug.md`](../../.gitlab/issue_templates/Bug.md) и [`.gitlab/issue_templates/Feature.md`](../../.gitlab/issue_templates/Feature.md).
- **Связь с ветками и MR:**
  - Для задачи `#<id>` желательно указывать номер в ветке (`feat/12-short-slug`, `fix/15-scroll-bug`).
  - В описании MR добавляйте `Closes #<id>` (автоматически закроет задачу при мерже в `main`) или `Refs #<id>` (если задача закрывается несколькими MR).
- **Метки доски:**
  - Статусы (`status::*`, взаимоисключающие): `status::design`, `status::in-progress`, `status::ready-for-release`, `status::qa`, `status::needs-user`, `status::blocked`, `status::needs-info`.
  - Области: `area::ui`, `area::core`, `area::skills`, `area::ci`, `area::packaging`, `area::server`, `area::release`.
  - Типы: `type::feature`, `type::bug`, `type::ux`, `type::enhancement`, `type::chore`, `type::refactor`.

## 3. Именование веток и коммитов

### Ветки

| Префикс     | Когда использовать                        | Пример                                   |
| ----------- | ----------------------------------------- | ---------------------------------------- |
| `feat/`     | Новая функциональность                    | `feat/sap-transport-collision-radar`     |
| `fix/`      | Исправление дефекта                       | `fix/diff-viewer-vertical-scroll`        |
| `refactor/` | Рефакторинг без смены поведения           | `refactor/worktree-tabs-layout`          |
| `chore/`    | Инфраструктура, CI, зависимости, тулинг   | `chore/gitlab-auto-updater`              |
| `docs/`     | Только документация                       | `docs/release-runbook`                   |
| `release/`  | Релизный MR (`CHANGELOG` + release notes) | `release/sap-ade-v1.6.0-t3.0.1.17`       |
| `sync/`     | Синхронизация upstream или `takt-core`    | `sync/upstream-v0.1.18`, `sync/core-1.6` |

### Conventional Commits

Формат: `<type>(<scope>): <краткое описание в повелительном наклонении>`

- **Типы:** `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `ci`, `build`, `chore`.
- **Scope:** `sap-ade`, `sap-ade-ui`, `sap-ade-core`, `sap-ade-adapter`, `release`, `ci`, `desktop`, `server`.
- **Зачем строго соблюдать:** `scripts/sap-ade/release.mjs prepare` автоматически строит черновик релизных нот для окна автообновления Desktop-приложения и `CHANGELOG.md` напрямую из `feat` / `fix` / `perf` коммитов.

Примеры:

```text
feat(sap-ade): настроить автообновление из GitLab GPR и релизный цикл
fix(sap-ade-ui): восстановить вертикальную прокрутку в просмотрщике диффов
chore(release): sap-ade-v1.6.0-t3.0.1.17
```

## 4. Оформление Merge Request

Каждый MR оформляется на русском языке строго в трёх секциях (см. [`.gitlab/merge_request_templates/Default.md`](../../.gitlab/merge_request_templates/Default.md) и навык [`takt-mr-ready`](../../.agents/skills/takt-mr-ready/SKILL.md)):

```markdown
## Суть

<Минимальный визуал: дерево файлов/вызовов, diff-схема или Mermaid + краткие тезисы без воды.>

## Подтверждение

- **До:** <скриншот / вывод команды / падающий тест>
- **После:** <скриншот / вывод команды / проходящий тест>

## Риск мержа

- **Дверь:** <двухсторонняя | односторонняя>
- **Blast Radius:** <локальный | средний | высокий> (<затронутая область>)
```

Требования к MR:

- **Суть:** показывайте структуру и границы изменений наглядно (дерево, diff или диаграмма), без пересказа каждого файла прозой.
- **Подтверждение:** обязательны реальные доказательства — вывод `verify.mjs`, `glab ci lint`, скриншоты Light + Dark для UI-изменений.
- **Риск мержа:** честно указывайте обратимость (`двухсторонняя` vs `односторонняя`) и радиус поражения.

## 5. Обязательные проверки перед открытием MR

В T3 Code доступен готовый проектный экшен **`SAP ADE: Checks`** (из [`t3.json`](../../t3.json)). Единая точка проверки:

```sh
node scripts/sap-ade/verify.mjs --changed         # быстрая проверка по изменённым файлам + gates + diff hygiene
node scripts/sap-ade/verify.mjs --changed --ui    # то же + @sap-ade/ui и Chromium browser tests
node scripts/sap-ade/verify.mjs --full            # полный прогон всех SAP ADE пакетов, seam-тестов и scripts/sap-ade
```

Для Markdown и файлов вне пакетов (например `.agents/skills/`):

```sh
pnpm exec vp fmt --check .agents/skills docs/sap-ade
```

Для изменений CI дополнительно проверяйте YAML живым линтером GitLab:

```sh
glab ci lint .gitlab-ci.yml
```

## 6. Создание и быстрое слияние MR (Trunk-Based Flow)

```sh
git push -o ci.skip -u origin HEAD
glab mr create --target-branch main --remove-source-branch --fill
```

Правила слияния:

- **Не копить MR в очереди rebase + CI:** после прохождения локального `verify.mjs` (и опционального ревью на Neon High для нетривиальных задач) оркестратор вливает готовый MR в `main` сразу (`--remove-source-branch`). Пуш с `-o ci.skip` убирает дублирующий MR-пайплайн — полноценный CI прогоняется один раз на коммите слияния в `main`.
- **Self-healing `main` (fix forward):** если после мержа `main`-пайплайн упал (`red` / `masked_red`), `takt-ci-diagnose` автоматически перезапускает подтверждённый флейк раннера или поднимает отдельного быстрого фикс-воркера на `main`.
- При серии из нескольких зависимых MR подряд на промежуточные мержи передаётся `[ci skip]`, чтобы полный CI шёл только на финальном коммите волны.
- В `main` прямые push и force-push заблокированы на сервере (Protected branch: _Allowed to push: No one_, _Allowed to merge: Maintainers_).

## 7. Синхронизация зависимостей и зеркала

- **Обновление `@sap-ade/core` + Go-sidecar:** в отдельной ветке `sync/core-<ver>` запустить `node scripts/sap-ade/sync-core.mjs --source ../sap-ade-core` и проверить `--check`, затем оформить MR.
- **Обновление upstream T3 Code:** в отдельной ветке `sync/upstream-v0.1.X` запустить `node scripts/sap-ade/sync-upstream.mjs --tag v0.1.X`, обновить `SAP_ADE_BASE_TAG` в `.gitlab-ci.yml` и оформить MR.
- **Приватное GitHub-зеркало (`github`):** используется только для multi-OS CI (Windows/Linux/macOS); синхронизируется автоматически на шаге `release.mjs tag` (или вручную `git push github main`).

## 8. Оркестрация и автоматизация в T3 Code

Координация разработки Takt выполняется нативно в T3 Code (без внешних оркестраторов):

- **Скиллы координации и исполнения:** [`.agents/skills/takt-orchestrator`](../../.agents/skills/takt-orchestrator/SKILL.md), [`takt-release`](../../.agents/skills/takt-release/SKILL.md), [`takt-ui-design`](../../.agents/skills/takt-ui-design/SKILL.md) дополняют исполнительские скиллы `takt-bugfix`, `takt-ui-feature`, `takt-mr-ready` и `takt-figma-*`.
- **Треды и хосты:** все изменения кода выполняются в изолированных `worktree`-тредах, сгруппированных по релизной волне, с маршрутизацией тяжёлых сборок на прилинкованную рабочую станцию; опциональное `/code-review` (когда нужно для нетривиальных изменений) выполняется на `antigravity` / `gemini-4-neon` (`thought_level: "high"`).
- **Durable T3 Workflows (`~/.t3-sap-ade/workflows/`):**
  - `takt-triage` (`webhook` + резервный 0-token поллинг) — триаж новых задач GitLab с аппрувом в **Workflows → Needs you**.
  - `takt-ci-diagnose` (`webhook` из `notify_t3_ci_webhook` + резервный поллинг) — авто-лечение `main` (авто-ретрай флейка раннера или запуск быстрого фикс-воркера при регрессии; эскалация в **Needs you** при повторе/неясной ошибке).
  - `takt-delivery` — конвейер доставки задачи (хост-роутинг, опциональный Figma Gate, реализация в worktree, опциональное ревью на Neon High, **авто-мерж готового MR в `main`**).
  - `takt-release` (`concurrency: 1`) — сквозной релиз `takt-core → takt → takt-docs` с Layer B QA, гейтом аппрува перед тегом, вебхуком GitHub Actions (`Notify T3 release workflow`) и синхронизацией GitLab GPR.
  - `takt-upstream-watch` — ежедневная проверка новых тегов `upstream` T3 Code с сухим прогоном `sync-upstream.mjs --dry-run`.
  - `takt-ci-audit` — еженедельный аудит скорости и флейков CI (GitLab + GitHub Actions) с предложениями точечных ускорений в **Needs you**.
- **Переменные вебхуков в CI (опциональные):**
  - GitLab CI/CD Variables: `T3_WEBHOOK_CI_URL`, `T3_WEBHOOK_SECRET` (для `notify_t3_ci_webhook` в `.gitlab-ci.yml`).
  - GitHub Actions Secrets: `T3_WEBHOOK_GH_RELEASE_URL`, `T3_WEBHOOK_SECRET` (для шага `Notify T3 release workflow` в `.github/workflows/sap-ade-release.yml`).
