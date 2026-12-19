# Multi-stage Dockerfile for Next.js 15 + Python 3 + FFmpeg
# Optimized for UGC Master & MetaCleaner AIO Engine

FROM node:20-bookworm-slim AS base
WORKDIR /app

# Install runtime dependencies: Python 3 and FFmpeg
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    ffmpeg \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Stage 1: Install Node.js dependencies
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json* bun.lock* ./
RUN npm install --legacy-peer-deps

# Stage 2: Build the Next.js application and prebuilt C99 DSP binaries
FROM base AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Compile native C99 DSP binaries once at image build time (no runtime compiler needed)
RUN chmod +x scripts/build-native.sh && bash scripts/build-native.sh

# Build standalone Next.js bundle and execute prepare-standalone script
RUN npm run build

# Stage 3: Production runner (no gcc, read-only safe)
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV NEXT_TELEMETRY_DISABLED=1

# Create non-root system user for security
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# Copy built application assets, shared policy config, prebuilt DSP binaries, and standalone output
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/data ./data
COPY --from=builder /app/scripts ./scripts

# Ensure /tmp has correct read/write permissions for video processing and native DSP binaries stay executable
RUN mkdir -p /tmp && \
    chown -R nextjs:nodejs /app /tmp && \
    chmod 755 /app/scripts/bin/* 2>/dev/null || true && \
    chmod 1777 /tmp

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/api/health || exit 1

CMD ["node", "server.js"]
