# Порядок работы с репозиторием (`t3code-sap-ade`)

Единые правила разработки, ревью и интеграции изменений в форке `gl.sdvor.com/sap-agent-tools/t3code-sap-ade`.

См. также:

- [Регламент релизов и автообновлений](./release-process.md)
- [Топология, первичное развёртывание и локальная установка](./deployment.md)
- [Справочник скриптов `scripts/sap-ade`](./../../scripts/sap-ade/README.md)

## 1. Главные принципы

1. **Рабочий язык — русский.** Задачи в GitLab Issues, заголовки и описания MR, релизные ноты (`docs/sap-ade/releases/<X.Y.Z>.md`), `CHANGELOG.md` и документация форка (`docs/sap-ade/`) ведутся **на русском языке**. Префиксы Conventional Commits (`feat(sap-ade):`, `fix(sap-ade-ui):`), идентификаторы кода, команды и технические маркеры парсеров (`<summary>Full changelog</summary>`) остаются на английском.
2. **Трекер задач — GitLab Issues.** Все задачи, баги, фичи и планы ведутся в [GitLab Issues проекта](https://gl.sdvor.com/sap-agent-tools/t3code-sap-ade/-/issues) (не в GitHub Issues и не в сторонних документах).
3. **Только через Merge Request.** Ветка `sap-ade/main` защищена — прямые push в неё запрещены. Любые изменения (фичи, фиксы, документация, релизные коммиты, синхронизация ядра/upstream) попадают в `sap-ade/main` исключительно через MR в корпоративном GitLab.
4. **Один MR — одна задача.** Не смешивайте функциональные изменения с релизным коммитом, обновлением upstream или вендорингом `@sap-ade/core`.
5. **Релиз — отдельный коммит и отдельный MR.** Подготовка релиза (`CHANGELOG.md` + `docs/sap-ade/releases/<X.Y.Z>.md`) оформляется отдельным MR `release/sap-ade-v<X.Y.Z>-t3.<upstream>` с коммитом `chore(release): ...`, после слияния которого ставится тег на `sap-ade/main`.
6. **Минимальный дифф в upstream-файлах.** Логика SAP ADE живёт в `packages/sap-ade-*`, `scripts/sap-ade/`, `docs/sap-ade/`, а точки интеграции в upstream-коде (швы) держатся минимальными, чтобы синхронизация с `pingdotgg/t3code` проходила без конфликтов.

## 2. Ведение задач (GitLab Issues)

- **Источник задач:** `gl.sdvor.com/sap-agent-tools/t3code-sap-ade/-/issues` (`glab issue list`, `glab issue create`, `glab issue view <id>`).
- **Шаблоны задач:** [`.gitlab/issue_templates/Bug.md`](../../.gitlab/issue_templates/Bug.md) и [`.gitlab/issue_templates/Feature.md`](../../.gitlab/issue_templates/Feature.md).
- **Связь с ветками и MR:**
  - Для задачи `#<id>` желательно указывать номер в ветке (`feat/12-short-slug`, `fix/15-scroll-bug`).
  - В описании MR добавляйте `Closes #<id>` (автоматически закроет задачу при мерже в `sap-ade/main`) или `Refs #<id>` (если задача закрывается несколькими MR).
- **Базовые лейблы:** `type::feature`, `type::bug`, `type::chore`, `area::ui`, `area::server`, `area::packaging`, `area::release`.

## 3. Именование веток и коммитов

### Ветки

| Префикс     | Когда использовать                        | Пример                                    |
| ----------- | ----------------------------------------- | ----------------------------------------- |
| `feat/`     | Новая функциональность                    | `feat/sap-transport-collision-radar`      |
| `fix/`      | Исправление дефекта                       | `fix/diff-viewer-vertical-scroll`         |
| `refactor/` | Рефакторинг без смены поведения           | `refactor/worktree-tabs-layout`           |
| `chore/`    | Инфраструктура, CI, зависимости, тулинг   | `chore/gitlab-auto-updater`               |
| `docs/`     | Только документация                       | `docs/release-runbook`                    |
| `release/`  | Релизный MR (`CHANGELOG` + release notes) | `release/sap-ade-v0.5.0-t3.0.1.14`        |
| `sync/`     | Синхронизация upstream или `sap-ade-core` | `sync/upstream-v0.1.15`, `sync/core-0.12` |

### Conventional Commits

Формат: `<type>(<scope>): <краткое описание в повелительном наклонении>`

- **Типы:** `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `ci`, `build`, `chore`.
- **Scope:** `sap-ade`, `sap-ade-ui`, `sap-ade-core`, `sap-ade-adapter`, `release`, `ci`, `desktop`, `server`.
- **Зачем строго соблюдать:** `scripts/sap-ade/release.mjs prepare` автоматически строит черновик релизных нот для окна автообновления Desktop-приложения и `CHANGELOG.md` напрямую из `feat` / `fix` / `perf` коммитов.

Примеры:

```text
feat(sap-ade): настроить автообновление из GitLab GPR и релизный цикл
fix(sap-ade-ui): восстановить вертикальную прокрутку в просмотрщике диффов
chore(release): sap-ade-v0.5.0-t3.0.1.14
```

## 4. Оформление Merge Request (навык `pr`)

Каждый MR оформляется по шаблону [`.gitlab/merge_request_templates/Default.md`](../../.gitlab/merge_request_templates/Default.md) (подставляется в GitLab автоматически):

```markdown
## Summary

<Минимальный визуал: дерево файлов/вызовов, diff-схема, псевдокод или Mermaid. Без преамбул.>

## Evidence

- **Before:** <скриншот / вывод команды / падающий тест>
  **After:** <скриншот / вывод команды / проходящий тест>

## Merge Danger

**Door:** <two-way | one-way>

<При необходимости — как откатить>

**Blast Radius:** <одно слово: local | ui | server | packaging | ci | release>

<Возможные риски для пользователей и смежных подсистем>
```

Требования к MR:

- **Summary:** показывайте структуру и границы изменений наглядно (дерево, diff или диаграмма), без пересказа каждого файла прозой.
- **Evidence:** обязательны реальные доказательства — вывод тестов, `glab ci lint`, скриншоты для UI-изменений.
- **Merge Danger:** честно указывайте обратимость (`two-way` vs `one-way`) и радиус поражения.

## 5. Обязательные проверки перед открытием MR

В T3 Code доступен готовый проектный экшен **`SAP ADE: Checks`** (из [`t3.json`](../../t3.json)). Эквивалентные команды вручную:

```sh
mkdir -p /var/tmp/sap-testtmp
TMPDIR=/var/tmp/sap-testtmp node --test scripts/sap-ade/*.test.mjs
node scripts/sap-ade/verify-desktop-packaging.mjs
pnpm --filter @sap-ade/core test
pnpm --filter @sap-ade/t3-adapter test
pnpm --filter @sap-ade/ui test
pnpm exec vp test run apps/server/src/sapAde.seam.test.ts packages/shared/src/FeatureFlags.test.ts
pnpm exec vp lint --report-unused-disable-directives scripts/sap-ade packages/sap-ade-core packages/sap-ade-t3-adapter packages/sap-ade-ui
pnpm exec vp fmt --check scripts/sap-ade docs/sap-ade packages/sap-ade-core packages/sap-ade-t3-adapter packages/sap-ade-ui
```

Для изменений CI дополнительно проверяйте YAML живым линтером GitLab:

```sh
glab ci lint .gitlab-ci.yml
```

## 6. Создание и слияние MR

```sh
git push -u origin HEAD
glab mr create --target-branch sap-ade/main --remove-source-branch --fill
```

Правила слияния:

- Дождаться зелёного пайплайна (`sap-ade:gates`, `sap-ade:test`, `sap-ade:seam`).
- Включить удаление исходной ветки (`--remove-source-branch`).
- Избегать force-push в общие ветки; в `sap-ade/main` force-push заблокирован на сервере.
- (Рекомендуется) в настройках `gl.sdvor.com` → **Settings → Repository → Protected branches** для `sap-ade/main` выставить _Allowed to push and merge: No one_ и _Allowed to merge: Maintainers_, чтобы правило «только через MR» контролировалось технически даже для мейнтейнеров.

## 7. Синхронизация зависимостей и зеркала

- **Обновление `@sap-ade/core` + Go-sidecar:** в отдельной ветке `sync/core-<ver>` запустить `node scripts/sap-ade/sync-core.mjs --source ../sap-ade-core` и проверить `--check`, затем оформить MR.
- **Обновление upstream T3 Code:** в отдельной ветке `sync/upstream-v0.1.X` запустить `node scripts/sap-ade/sync-upstream.mjs --tag v0.1.X`, обновить `SAP_ADE_BASE_TAG` в `.gitlab-ci.yml` и оформить MR.
- **Приватное GitHub-зеркало (`github`):** используется только для multi-OS CI (Windows/macOS); синхронизируется автоматически на шаге `release.mjs tag` (или вручную `git push github sap-ade/main`).
