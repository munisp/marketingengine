FROM node:22-bookworm-slim AS build
WORKDIR /code
ARG VITE_AUTH_MODE=kimi
ENV VITE_AUTH_MODE=${VITE_AUTH_MODE}
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run check && npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /code
USER node
COPY --from=build --chown=node:node /code/package.json ./package.json
COPY --from=build --chown=node:node /code/dist ./dist
EXPOSE 3000
CMD ["node", "dist/boot.js"]
