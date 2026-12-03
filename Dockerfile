FROM node:22-bookworm-slim AS build
WORKDIR /code
ARG VITE_AUTH_MODE=kimi
ENV VITE_AUTH_MODE=${VITE_AUTH_MODE}
ARG VITE_MEDIA_BACKEND=
ENV VITE_MEDIA_BACKEND=${VITE_MEDIA_BACKEND}
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run check && npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
# ffmpeg + DejaVu fonts for MEDIA_BACKEND=local (scene cards and the final video).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /code
USER node
COPY --from=build --chown=node:node /code/package.json ./package.json
COPY --from=build --chown=node:node /code/dist ./dist
EXPOSE 3000
CMD ["node", "dist/boot.js"]
