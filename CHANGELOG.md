# Changelog

История релизов внутреннего SAP ADE форка T3 Code. Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии следуют [Semantic Versioning](https://semver.org/).

Релизные ноты для окна автообновления Desktop-приложения хранятся по одному файлу на релиз в [`docs/sap-ade/releases/`](docs/sap-ade/releases/).

## [Unreleased]

### Added

- Автообновление Desktop-клиента (Linux AppImage / `.deb` и Windows NSIS) из корпоративного GitLab Generic Package Registry (`gl.sdvor.com`) с отображением релизных нот и патчнотов.
- Автоматизация релизного цикла (`scripts/sap-ade/release.mjs`, `scripts/sap-ade/publish-gitlab-updates.mjs`) и проектные экшены в `t3.json`.
- Документация порядка работы через MR ([`docs/sap-ade/workflow.md`](docs/sap-ade/workflow.md)), шаблон MR по навыку `pr` и регламент релизов ([`docs/sap-ade/release-process.md`](docs/sap-ade/release-process.md)).

### Changed

- Флаг `sap_ade` включён по умолчанию в форке (`T3CODE_FEATURE_FLAGS=sap_ade=0` для отключения).
