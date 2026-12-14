# syntax=docker/dockerfile:1

# ---- 编译：在构建机本身的架构上交叉编译，多架构镜像也不用模拟器跑 Go 编译 ----
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY server/go.mod server/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY server/ ./
# SQLite 驱动是纯 Go 实现，关掉 CGO 得到一个不依赖系统库的静态程序
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w" -o /out/photo .

# ---- 运行：只放程序和网页文件；照片、数据库、后台密码都在 /data 卷里 ----
FROM alpine:3.21
RUN adduser -D -H -u 10001 photo \
 && mkdir -p /data \
 && chown photo:photo /data
COPY --from=build /out/photo /app/photo
COPY web/ /app/web/
USER photo
VOLUME ["/data"]
EXPOSE 8080
# 后台密码：可用环境变量 ADMIN_PASSWORD 指定；不指定时首次启动自动生成，存在 /data/admin-password.txt
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/api/site >/dev/null || exit 1
ENTRYPOINT ["/app/photo", "-addr", ":8080", "-web", "/app/web", "-data", "/data"]
