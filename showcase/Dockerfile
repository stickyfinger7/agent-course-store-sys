# 第五天课件「镜像和容器」三层结构对应实现：
# 第 1 层：基础系统文件 (Alpine Linux) + 第 2 层：Node.js 22 运行环境
FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8188

# 第 3 层：有间山 A/B/C 三端合一程序与离线前端静态资源（零外网 npm 下载依赖，秒级构建）
COPY rules.cjs server.cjs package.json ./
COPY public ./public

EXPOSE 8188

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8188/api/health || exit 1

CMD ["node", "server.cjs"]
