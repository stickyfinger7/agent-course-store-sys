# 有间山 · 门店三端实时联动工作台（单机整合与容器部署版）

将 A 顾客点单、B 吧台工作台、C 仓储库存整合至同一页面工作台，内置 72 种物料、6 个库区、168 个在库批次与近效期优先出库（FEFO）原子事务引擎，前端基于 SSE 实时同步并内置全部静态依赖，无需外网即可离线运行或一键容器化部署。

## 方式一：Docker 容器镜像打包与启动

在仓库根目录或 `showcase` 目录下均可直接执行：

```bash
# 1. 打包镜像（基于 node:22-alpine，内置静态库免外网 npm 下载）
docker build -t yjs-showcase:v1 .

# 2. 用镜像创建并启动容器
docker run -d --name yjs-store -p 8188:8188 yjs-showcase:v1

# 3. 查看容器状态与健康检查
docker ps
```

也可使用 Docker Compose 一键启动：

```bash
docker compose up -d --build
```

启动后浏览器访问：`http://127.0.0.1:8188/`（或宿主机对应 IP 与云平台映射域名）。

## 方式二：Node.js 直接启动

无需执行 `npm install`，直接运行：

```bash
node server.cjs
```

Windows 下也可直接双击 `启动有间山三端展示台.cmd` 自动启动并打开浏览器。
