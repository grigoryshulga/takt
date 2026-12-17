<p align="center">
  <a href="https://grigoryshulga.github.io/takt-docs/">
    <img src="./assets/prod/logo.svg" width="80" height="80" alt="Логотип Takt (#6 Takt Miter)" />
  </a>
</p>

<h1 align="center">Takt</h1>

<p align="center"><strong>Агентная среда разработки для SAP (ERP и EWM)</strong> — неофициальный специализированный форк <a href="https://github.com/pingdotgg/t3code">T3 Code</a>.</p>

<p align="center">
  <a href="https://grigoryshulga.github.io/takt-docs/"><strong>Документация</strong></a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/guide/getting-started">Быстрый старт</a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/guide/workflow">Процесс работы с SAP</a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/guide/architecture">Архитектура</a> ·
  <a href="https://grigoryshulga.github.io/takt-docs/changelog">История изменений</a>
</p>

**Takt** объединяет мультиагентную десктопную и веб-среду на базе [T3 Code](https://github.com/pingdotgg/t3code) с детерминированным инженерным слоем для SAP: изолированными Git worktree, встроенным Go-сайдкаром (`takt-core`), набором из 40+ MCP-инструментов `sap-ade`, контуром Human-in-the-loop Diff и пакетной публикации, а также встроенными SAP-инспекторами.

> **Уведомление о неофициальном форке:** Takt — независимый неофициальный форк [T3 Code](https://t3.codes) ([`pingdotgg/t3code`](https://github.com/pingdotgg/t3code), [MIT License](./LICENSE)). Проект не аффилирован с T3 Tools, Inc., не одобрен и не поддерживается этой компанией. См. [`TRADEMARK.md`](./TRADEMARK.md).

## Возможности Takt для SAP и ABAP

- **Публикация в SAP с контролем человека (`reviewDigest`):** ИИ-агенты готовят изменения локально в Git worktree и отправляют структурированные планы через MCP. Активация в `DEV` заблокирована до тех пор, пока разработчик не просмотрит полный Diff и явно не подтвердит публикацию.
- **Пакетная публикация и восстановление:** объединяйте `$NEW_TRANSPORT`, структуры и таблицы DDIC, интерфейсы, классы и проверки синтаксиса в единый пакет с предпроверкой `deferred_upstream`, сверкой CTS и продолжением с шага `K+1`.
- **SAP-панель с 3 вкладками и историей снимков:** отдельные вкладки **«Ожидающие»**, **«Подтверждённые»** и **«Сводка»**, контентно-адресуемые снимки публикаций (`.git/sap-ade-publications/`), построчные комментарии ревью с отправкой агенту и просмотр Diff с полным контекстом.
- **Встроенные SAP-инспекторы:** обозреватель репозитория, просмотр DDIC и данных таблиц (SE16), граф Where-Used, запуск ABAP Unit, обзор транспортов STMS и просмотр дампов ST22 (по всем пользователям или текущему пользователю).
- **Встроенный Go-сайдкар и инструментарий ABAP 7.02:** Go-сайдкар (`sap-ade-sidecar`) без внешних зависимостей рантайма с профилями ролей, пробросом MCP для субагентов, точечным `sap_format` (`changedOnly` / `lineRanges`) и встроенным набором навыков ABAP-разработки.
- **Встроенная тема `Takt Classic`:** собственные палитры `Sichtbeton Light` и `Basalt Dark`, согласованные для чата, подсветки синтаксиса ABAP, просмотра Diff и встроенного терминала.
- **Полная база T3 Code:** поддержка собственных подписок Claude Code, Codex, OpenCode, Antigravity или ACP-агентов, изоляция через worktree, встроенный терминал, предпросмотр браузера и удалённый доступ.

## Репозитории экосистемы Takt

| Репозиторий                                               | Назначение                                                                                                                   |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [`takt`](https://github.com/grigoryshulga/takt)           | Основная десктопная и веб-среда (форк T3 Code + SAP-адаптер и UI)                                                            |
| `takt-core`                                               | Доменный Go-сайдкар (`sap-ade-sidecar`), MCP-сервер и TypeScript-контракты хоста и протокола                                 |
| `takt-skills`                                             | Пакет навыков инженерной разработки под ABAP 7.02, детерминированный форматтер и профили `abaplint` v702                     |
| [`takt-docs`](https://github.com/grigoryshulga/takt-docs) | Публичный сайт документации на VitePress ([`grigoryshulga.github.io/takt-docs`](https://grigoryshulga.github.io/takt-docs/)) |

## Документация

- **Пользовательская и архитектурная документация:** [`https://grigoryshulga.github.io/takt-docs/`](https://grigoryshulga.github.io/takt-docs/)
- **Документация базового T3 Code:** [`./docs/README.md`](./docs/README.md) · [Установка и провайдеры](./docs/user/install.md) · [Контроль версий](./docs/user/source-control.md) · [ACP-провайдеры](./docs/user/providers-acp.md)
- **Инженерная документация форка:** [`./docs/sap-ade/workflow.md`](./docs/sap-ade/workflow.md) · [`./docs/sap-ade/deployment.md`](./docs/sap-ade/deployment.md) · [`./docs/sap-ade/release-process.md`](./docs/sap-ade/release-process.md) · [`./scripts/sap-ade/README.md`](./scripts/sap-ade/README.md)

## Разработка и проверка

```bash
pnpm install
pnpm dev
node scripts/sap-ade/verify.mjs --changed
node scripts/sap-ade/verify.mjs --full
node scripts/sap-ade/check-seam-budget.mjs --base v0.1.16 --json
node scripts/sap-ade/verify-desktop-packaging.mjs --json
```

## Лицензия и товарные знаки

- Исходный код в этом репозитории распространяется под лицензией [MIT](./LICENSE).
- Лицензия MIT распространяется **только на исходный код**. Takt использует собственное название, логотип-написание, знак `#6 Takt Miter` и иконки и является неофициальным форком T3 Code (см. [`TRADEMARK.md`](./TRADEMARK.md)).
