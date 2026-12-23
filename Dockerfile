FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY server ./server
COPY client ./client
RUN npm run build && npm prune --omit=dev && chmod -R a+rX dist

FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node scripts/load.mjs ./scripts/load.mjs
USER node
EXPOSE 4000
CMD ["node","dist/index.js"]
