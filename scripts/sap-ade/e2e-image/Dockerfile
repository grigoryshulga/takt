# Prebaked CI image for `sap-ade:web-test` and `sap-ade:e2e` in takt (formerly t3code-sap-ade).
# Eliminates per-job `apt-get` (`zstd` + `playwright-core install-deps chromium`),
# Chromium headless shell download, and `npm install pnpm` on GitLab fleeting runners.
#
# Build & publish instructions: see scripts/sap-ade/e2e-image/README.md.

ARG NODE_IMAGE=node:26-bookworm
FROM ${NODE_IMAGE}

ARG NODE_IMAGE=node:26-bookworm
ARG PNPM_VERSION=12.26.0
ARG PLAYWRIGHT_VERSION=1.64.1

ENV PNPM_HOME=/opt/pnpm \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    SAP_ADE_E2E_PREBAKED=1 \
    PATH="/opt/pnpm/bin:/opt/pnpm/node_modules/.bin:${PATH}"

RUN set -eux; \
    apt-get update -o Acquire::Languages=none; \
    apt-get install -y --no-install-recommends zstd; \
    mkdir -p "${PNPM_HOME}" "${PLAYWRIGHT_BROWSERS_PATH}"; \
    npm install --prefix "${PNPM_HOME}" --no-audit --no-fund "pnpm@${PNPM_VERSION}"; \
    printf '%s' "${PNPM_VERSION}" > "${PNPM_HOME}/.version"; \
    mkdir -p /tmp/pw-setup; \
    npm install --prefix /tmp/pw-setup --no-audit --no-fund "playwright-core@${PLAYWRIGHT_VERSION}"; \
    /tmp/pw-setup/node_modules/.bin/playwright-core install-deps chromium; \
    /tmp/pw-setup/node_modules/.bin/playwright-core install --only-shell chromium; \
    printf '%s' "${PLAYWRIGHT_VERSION}" > "${PLAYWRIGHT_BROWSERS_PATH}/.playwright-version"; \
    rm -rf /tmp/pw-setup /var/lib/apt/lists/* /root/.npm /tmp/*; \
    zstd --version; \
    pnpm --version; \
    find "${PLAYWRIGHT_BROWSERS_PATH}" -maxdepth 2 -name 'chromium_headless_shell*' -print -quit | grep -q .

LABEL org.opencontainers.image.title="t3code-sap-ade-e2e" \
      org.opencontainers.image.description="Prebaked Node 26 + zstd + pnpm + Playwright Chromium headless shell image for SAP ADE CI" \
      org.opencontainers.image.source="https://github.com/grigoryshulga/takt" \
      sap.ade.node_image="${NODE_IMAGE}" \
      sap.ade.pnpm_version="${PNPM_VERSION}" \
      sap.ade.playwright_version="${PLAYWRIGHT_VERSION}"
