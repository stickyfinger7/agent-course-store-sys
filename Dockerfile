FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8188

COPY showcase/rules.cjs showcase/server.cjs showcase/package.json ./
COPY showcase/public ./public

EXPOSE 8188

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8188/api/health || exit 1

CMD ["node", "server.cjs"]