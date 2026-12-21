# Orion reference Next.js template — Docker deploy target.
# Build with: ORION_STANDALONE=1 pnpm build (enabled inside this stage).
FROM node:24-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

# ---- Dependencies ----
FROM base AS deps
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

# ---- Build ----
FROM base AS builder
RUN corepack enable
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 \
    ORION_STANDALONE=1 \
    NODE_ENV=production \
    BETTER_AUTH_SECRET=build-time-placeholder \
    DATABASE_URL=file:./.data/build.db \
    NEXT_PUBLIC_APP_URL=http://localhost:3000
RUN pnpm build

# ---- Runtime ----
FROM base AS runner
RUN corepack enable
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup --system --gid 1001 orion && adduser --system --uid 1001 orion
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
USER orion
EXPOSE 3000
CMD ["node", "server.js"]
