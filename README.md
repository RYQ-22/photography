# Ricky/photo

```
web/            前台（index.html）与后台（admin/）静态页面
server/         Go 后端：API、图片处理、EXIF 提取、SQLite
data/           运行时生成：photos.db、originals/ 原图、large/ 大图、thumb/ 缩略图
```

## 运行

需要 Go 1.22+（纯 Go 实现，不需要 CGO / gcc）。

在 WSL 里（或任何装了 Go 的 Linux/macOS）：

```
cd server
go run . -web ../web -data ../data -addr :8080
```

部署时可以编译成单个二进制：`go build -o photo-server .`

- 前台：http://localhost:8080/
- 后台：http://localhost:8080/admin/
- 后台密码：设置环境变量 `ADMIN_PASSWORD`；未设置时首次启动会生成随机密码，保存在 `data/admin-password.txt`。
- 前台的头像、背后大字、名字、About、联系链接、网页标题：后台右上角 **Site Info** 里设置。

## Docker

镜像里只有程序和网页文件；照片、数据库、后台密码都放在容器的 `/data` 卷里，删掉 / 升级容器不会丢数据。

```
docker run -d --name photo -p 8080:8080 \
  -v photo-data:/data \
  -e ADMIN_PASSWORD=换成你的密码 \
  --restart unless-stopped \
  ghcr.io/<GitHub 用户名>/<仓库名>:latest
```

- 不设 `ADMIN_PASSWORD` 时，首次启动生成的密码在卷里：`docker exec photo cat /data/admin-password.txt`
- 备份：备份 `photo-data` 这个卷即可。
- 升级：`docker pull` 新镜像后删掉旧容器、用同样的命令重新 `docker run`。
- 本地自己构建：在项目根目录 `docker build -t photo .`
- 公网部署时建议在前面加 Caddy / Nginx 提供 HTTPS。

### 自动发布镜像

`.github/workflows/docker-publish.yml`：每次推送到 `main` 分支，GitHub Actions 自动构建 amd64 + arm64 两种架构的镜像，发布到 GitHub Container Registry：

- `ghcr.io/<用户名>/<仓库名>:latest`：最新版本
- `ghcr.io/<用户名>/<仓库名>:sha-xxxxxxx`：每次提交一个，方便回滚
- 推送 `v1.2.3` 这样的标签时，另外发布 `1.2.3` 和 `1.2`

用仓库自带的 `GITHUB_TOKEN` 登录，不需要配置任何密钥。第一次发布后，镜像默认是私有的；要让别人（或服务器）免登录拉取，到 GitHub 个人主页的 Packages → 这个镜像 → Package settings 里改成 Public。

## 上传后自动做什么

1. 按 EXIF 方向自动旋转。
2. 生成大图（长边 2400px）和缩略图（长边 1000px），统一转成 JPEG；重新编码会去掉 GPS 等元数据，原图另存在 `data/originals/`（不对外提供访问）。
3. 读取机身、镜头、焦距（优先 35mm 等效）、光圈、快门、ISO、拍摄时间，写入 SQLite。
4. 生成一个约 10×7 像素的占位色块（base64，约 300 字节）存进数据库，随照片列表一起返回；前台先把它模糊放大显示，网速慢时也不会是空白，真图加载完再淡入。
5. 原始 EXIF 值单独保存；后台修改的是前台展示值，随时可以“恢复 EXIF”。

支持 JPEG / PNG / WebP。HEIC 暂不支持，请先导出为 JPEG。

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/photos` | 前台：已公开的照片 |
| GET | `/api/site` | 前台：Site Info（头像、大字、名字、About、链接、标题） |
| POST | `/api/admin/login` | `{password}` |
| GET | `/api/admin/photos` | 全部照片（含隐藏） |
| POST | `/api/admin/photos` | multipart，字段 `file`，每次一张 |
| PUT | `/api/admin/photos/{id}` | 修改标题、地点、拍摄信息、是否公开 |
| POST | `/api/admin/photos/{id}/reset-exif` | 拍摄信息恢复为 EXIF 原值 |
| DELETE | `/api/admin/photos/{id}` | 删除记录与所有文件 |
| PUT | `/api/admin/order` | `{ids:[...]}` 排序 |
| PUT | `/api/admin/site` | 保存 Site Info |
