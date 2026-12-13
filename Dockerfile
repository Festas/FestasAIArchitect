FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY packages ./packages
COPY tsconfig.base.json ./
RUN npm ci && npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app/packages ./packages
USER node
CMD ["node", "-e", "console.log('Scaffold only: bot is not implemented');"]
