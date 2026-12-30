# syntax=docker/dockerfile:1
# The scanner. It holds no secrets, and everything it's given is untrusted. See docs/scanner-isolation.md.
# Built from the repository root: docker build -f scanner/Dockerfile .
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS tools
ARG TARGETARCH
WORKDIR /tools
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
# Every download is checked against the hash recorded here. To update one, change its version and both hashes.
RUN set -eu; \
  get() { curl -fsSL --retry 3 -o "$1" "https://github.com/$3"; echo "$2  $1" | sha256sum -c -; }; \
  case "$TARGETARCH" in \
    amd64) \
      get opengrep c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74 opengrep/opengrep/releases/download/v2.2.0/opengrep_linux_x86; \
      get gitleaks.tgz 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz; \
      get trivy.tgz c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6 aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-64bit.tar.gz; \
      get osv-scanner 8ef2f8645e489d8801cfa658c6e7baca2a51e8972170a09e80bedd4ccb768494 google/osv-scanner/releases/download/v2.8.0/osv-scanner_linux_amd64 ;; \
    arm64) \
      get opengrep 135a399a546e555f386dec49fd66ccd4a569245d0e304b0109974c98d97470ca opengrep/opengrep/releases/download/v2.2.0/opengrep_linux_aarch64; \
      get gitleaks.tgz e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_arm64.tar.gz; \
      get trivy.tgz fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595 aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-ARM64.tar.gz; \
      get osv-scanner ec0fa80a543d7d932b9dbc2e8dab5ccf683a10ca236dde51070509bb04a43f63 google/osv-scanner/releases/download/v2.8.0/osv-scanner_linux_arm64 ;; \
    *) echo "No scanners for $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  tar -xzf gitleaks.tgz gitleaks; tar -xzf trivy.tgz trivy; rm ./*.tgz; chmod 755 ./*

# The parser for our own checks. The lockfile has a hash for each package.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS packages
RUN npm install -g pnpm@12.25.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY scanner/package.json scanner/
COPY packages/keys/package.json packages/keys/
RUN pnpm install --frozen-lockfile --prod --filter @palouse/scanner

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS scanner
COPY --from=tools /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=tools /tools/ /usr/local/bin/
COPY packages/rules/ /rules/
COPY scanner/src/ /scanner/
# The links in the scanner's own folder point to these two.
COPY packages/keys/ /packages/keys/
COPY --from=packages /app/node_modules/.pnpm/ /node_modules/.pnpm/
COPY --from=packages /app/scanner/node_modules/ /scanner/node_modules/
RUN chmod 755 /scanner/lockdown.sh && mkdir -p /work /data /jobs/in /jobs/out && chown node:node /work /data /jobs/in /jobs/out
ENV NODE_ENV=production
USER node
CMD ["node", "/scanner/watch.ts"]

# Fly machines are thrown away after one scan. This starts as root there, only to cut itself off and
# give up its rights before the code is opened. See src/lockdown.sh.
FROM scanner AS hosted
USER root
CMD ["node", "/scanner/serve.ts"]

# The default: self-hosted, where Docker does the cutting off.
FROM scanner
