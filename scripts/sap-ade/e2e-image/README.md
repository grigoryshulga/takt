# SAP ADE E2E Prebaked Docker Image

Воспроизводимый Docker-образ для джобы `sap-ade:e2e` в `.gitlab-ci.yml`.
Содержит `node:26-bookworm`, зафиксированный `pnpm`, системные библиотеки Debian для Chromium (`playwright-core install-deps chromium`) и бинарник `chromium_headless_shell` в `/opt/ms-playwright`.

## Зачем это нужно

Без prebaked-образа каждый запуск `sap-ade:e2e` на чистом fleeting-раннере тратит ~60–120 секунд на `apt-get update && playwright-core install-deps chromium`, установку `pnpm` и распаковку `ms-playwright`. С prebaked-образом окружение готово сразу после `docker pull`.

## Сборка и публикация

Тег образа привязан к версиям Node, `playwright-core` и `pnpm`, чтобы обновления были детерминированными:

```text
harbor.itlabs.io/<project>/t3code-sap-ade-e2e:node26-pw<PLAYWRIGHT_VERSION>-pnpm<PNPM_VERSION>
```

> Примечание: на корпоративном `gl.sdvor.com` встроенный GitLab Container Registry не развёрнут (`CI_REGISTRY` не задан), поэтому публикация выполняется в корпоративный `harbor.itlabs.io` (требуются учётные данные робота `HARBOR_USERNAME` / `HARBOR_PASSWORD` от команды инфраструктуры). До публикации джоба `sap-ade:e2e` безопасно использует фоллбэк `E2E_IMAGE: "$NODE_IMAGE"`.

### Когда обновлять образ

Обновляйте образ при смене любой из трёх версий:

1. `NODE_IMAGE` в `.gitlab-ci.yml`
2. `PNPM_VERSION` в `.gitlab-ci.yml` / `package.json`
3. `playwright-core` в `pnpm-lock.yaml` (проверить: `node -p "require('./scripts/node_modules/playwright-core/package.json').version"`)

### Рецепт пересборки

```sh
PNPM_VERSION="12.26.0"
PLAYWRIGHT_VERSION="1.64.1"
IMAGE="<REGISTRY_IMAGE>/sap-ade-e2e:node26-pw${PLAYWRIGHT_VERSION}-pnpm${PNPM_VERSION}"

docker build \
  --platform linux/amd64 \
  --build-arg PNPM_VERSION="${PNPM_VERSION}" \
  --build-arg PLAYWRIGHT_VERSION="${PLAYWRIGHT_VERSION}" \
  -t "${IMAGE}" \
  scripts/sap-ade/e2e-image

docker push "${IMAGE}"
```

После публикации обновите переменную `E2E_IMAGE` в `.gitlab-ci.yml`.

Если `playwright-core` в `pnpm-lock.yaml` обновился раньше пересборки образа, джоба `sap-ade:e2e` автоматически доустановит недостающую ревизию `chromium_headless_shell` без падения сборки.
