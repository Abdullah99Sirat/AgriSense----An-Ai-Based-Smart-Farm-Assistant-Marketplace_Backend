# Production image for the AgriSense API.
#
# Two stages: the build stage compiles TypeScript with the dev dependencies
# (Prisma's CLI, tsc), the runtime stage carries only production modules. `npm start`
# runs ts-node and is a development convenience; a container should run the compiled
# output so the app does not pay a compile cost per boot and does not ship tsc.

FROM node:24-bookworm-slim AS build
WORKDIR /app

# Prisma's engine needs OpenSSL. The runtime stage installs it below; the build
# stage needs it too, because `prisma migrate deploy` is documented as running
# from this target.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

# Generated before tsc so the emitted code sees the real client types.
COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Prisma's query engine is a native binary that links against OpenSSL.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The generated client is not a dependency, so it has to be copied across.
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=build /app/dist ./dist
# Schema and migrations travel with the image so `prisma migrate deploy` can run
# in a one-off container against the same build.
COPY prisma ./prisma

# Runtime data read from disk, not from Postgres: the RAG corpus (disease ids and
# the prompt catalog) and the dialect lexicon. Without these the diagnosis path
# throws `Knowledge corpus not found` and answers 500. Named individually rather
# than copied as a directory so a rename fails the build instead of the first
# diagnosis. See .dockerignore for the build-time datasets kept out.
COPY agrisense_ai/data/agrisense_knowledge_base.json ./agrisense_ai/data/
COPY agrisense_ai/data/dialect_lexicon.json ./agrisense_ai/data/

# Local image uploads are a development fallback; production uses Supabase.
RUN mkdir -p uploads && chown -R node:node /app
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
