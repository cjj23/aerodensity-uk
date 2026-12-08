# Stage 1: Build the Vite React frontend and prune dev dependencies
FROM node:22-slim AS builder
WORKDIR /app

# Optional build-time Google Maps API key (app falls back to built-in vector radar map if unset)
ARG VITE_GOOGLE_MAPS_API_KEY=""
ENV VITE_GOOGLE_MAPS_API_KEY=${VITE_GOOGLE_MAPS_API_KEY}

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

# Stage 2: Minimal production runtime for Google Cloud Run
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.js ./server.js
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src ./src
COPY --from=builder /app/data ./data
COPY --from=builder /app/index.html /app/metadata.json /app/tsconfig.json /app/vite.config.ts /app/.env.example ./

USER node
EXPOSE 8080

CMD ["npm", "start"]
