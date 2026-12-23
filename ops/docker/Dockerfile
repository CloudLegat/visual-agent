FROM node:24.24.0-alpine3.24 AS base
WORKDIR /app
RUN corepack enable && corepack prepare yarn@4.12.0 --activate

FROM base AS tooling
ENV YARN_INSTALL_STATE_PATH=/app/node_modules/.yarn-install-state.gz
COPY package.json yarn.lock .yarnrc.yml ./
RUN yarn install --immutable

FROM tooling AS build
COPY . .
RUN yarn build && yarn workspaces focus --production

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
CMD ["node", "dist/src/consumer.js"]
