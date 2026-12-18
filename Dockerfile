# 构建浏览器资源和服务端 Vue 渲染器，安装依赖时使用锁文件。
FROM node:22-bookworm-slim AS frontend
WORKDIR /workspace/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/src ./src
COPY frontend/tsconfig.json frontend/vite.config.ts ./
RUN npm run build

# 使用 Java 21 兼容目标打包。集成测试也需要 Node.js。
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /workspace
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
COPY pom.xml .
COPY src ./src
COPY --from=frontend /workspace/frontend/dist ./frontend/dist
RUN mvn -B -ntp -Djava.version=21 clean verify

# 运行镜像只复制 JAR 和 Node.js，配置及持久化数据由部署环境提供。
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
COPY --from=build /workspace/target/alexb-blog.jar ./alexb-blog.jar
ENV SERVER_ADDRESS=0.0.0.0
ENV BLOG_DATA=/app/data
ENV BLOG_CONFIG=/app/config/blog.env
EXPOSE 8198
ENTRYPOINT ["java", "--enable-native-access=ALL-UNNAMED", "-jar", "/app/alexb-blog.jar"]
