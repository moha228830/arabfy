# The browser tests' image (spec 20.2): Chromium and the system libraries of the Playwright release the repository pins
# (playwright 1.49.1 in package.json), running THE SAME Node as the server (24, which has `crypto.argon2`), so the end-to-end
# journey hashes passwords with the real Argon2id and needs no stand-in. The Playwright image brings Node 22 at /usr/bin;
# the Node 24 binary of the official image is put first on the PATH, and nothing else of it is needed.
#
#   docker build -t arabfy-browser:dev docker/browser
#
# Keep the tag in step with the `playwright` version in package.json: the browsers inside are the ones that version drives.
FROM node:24-slim AS node

FROM mcr.microsoft.com/playwright:v1.49.1-jammy
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# Fail the build, not a test run, if the runtime is not what the program needs.
RUN test "$(/usr/local/bin/node -p 'process.versions.node.split(".")[0]')" = "24" \
 && /usr/local/bin/node -e "if (typeof require('node:crypto').argon2 !== 'function') process.exit(1)" \
 && test "$(command -v node)" = "/usr/local/bin/node"
