# StocMoon bot (relayer + keeper + intraday operator + indexer) for Railway or any container host.
# Build from the repository root:  docker build -f services/Dockerfile .
FROM node:22-slim
WORKDIR /app
RUN corepack enable

# install only the bot's dependencies (services + packages/core), cached until a manifest changes
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY services/package.json services/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter "services..."

COPY packages/core packages/core
COPY services services
COPY contracts/config contracts/config
COPY contracts/deployments contracts/deployments

ENV NODE_ENV=production
# settings come from the host's environment variables (see services/server.env.example)
CMD ["pnpm", "--filter", "services", "bot"]
