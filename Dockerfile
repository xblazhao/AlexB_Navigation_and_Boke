# 前后端分别构建，生产镜像通过内部网络通信。
FROM node:22-bookworm-slim AS web-build
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS frontend
WORKDIR /web
COPY --from=web-build /web/dist ./dist
COPY --from=web-build /web/server ./server
COPY --from=web-build /web/node_modules ./node_modules
COPY --from=web-build /web/package.json ./
ENV BLOG_HOST=0.0.0.0 BLOG_API=http://backend:8199
EXPOSE 8198
CMD ["node", "server/index.js"]

FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /workspace
COPY pom.xml .
COPY src/main ./src/main
RUN mvn -B -ntp -Djava.version=21 -Dmaven.test.skip=true package

FROM eclipse-temurin:21-jre AS backend
WORKDIR /app
# 正文、订阅和导出共用的 KaTeX 公式转换器需要 Node。
COPY --from=web-build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /workspace/target/alexb-blog.jar ./alexb-blog.jar
ENV SERVER_ADDRESS=0.0.0.0 BLOG_DATA=/app/data BLOG_CONFIG=/app/config/blog.env
EXPOSE 8199
ENTRYPOINT ["java", "--enable-native-access=ALL-UNNAMED", "-jar", "/app/alexb-blog.jar"]
