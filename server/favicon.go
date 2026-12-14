package main

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/image/draw"
)

// 网站图标 = Site Info 里设置的头像。
// 不直接跳转到头像原图：原图可能很大（几 MB 的 WebP）、在别的域名上、格式浏览器不一定当图标用，
// 加上 CDN / 浏览器缓存跳转结果，换了头像图标却不变。这里由服务器把头像裁成正方形、缩成 180px 的 PNG，
// 从本站直接返回；结果按头像地址缓存在内存里，换头像后自动重新生成，ETag 跟着变。
const faviconSize = 180

type faviconCache struct {
	mu   sync.Mutex
	src  string
	png  []byte
	etag string
	at   time.Time
}

var favCache faviconCache

func (a *App) favicon(w http.ResponseWriter, r *http.Request) {
	s, err := a.db.GetSite()
	if err != nil || s.Avatar == "" {
		http.NotFound(w, r)
		return
	}
	data, etag, err := a.faviconPNG(s.Avatar)
	if err != nil {
		// 生成失败（比如图床暂时打不开）：退回到直接跳转头像地址
		w.Header().Set("Cache-Control", "no-cache")
		http.Redirect(w, r, s.Avatar, http.StatusFound)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Write(data)
}

func (a *App) faviconPNG(src string) ([]byte, string, error) {
	favCache.mu.Lock()
	defer favCache.mu.Unlock()
	// 同一个头像地址 10 分钟内直接用缓存；图床上同名文件被替换时，最多 10 分钟后更新
	if favCache.src == src && favCache.png != nil && time.Since(favCache.at) < 10*time.Minute {
		return favCache.png, favCache.etag, nil
	}
	raw, err := a.readAvatar(src)
	if err != nil {
		return nil, "", err
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, "", err
	}
	// 从中间裁出正方形，再缩到 180×180
	b := img.Bounds()
	side := min(b.Dx(), b.Dy())
	min0 := image.Pt(b.Min.X+(b.Dx()-side)/2, b.Min.Y+(b.Dy()-side)/2)
	crop := image.Rectangle{Min: min0, Max: min0.Add(image.Pt(side, side))}
	dst := image.NewRGBA(image.Rect(0, 0, faviconSize, faviconSize))
	draw.CatmullRom.Scale(dst, dst.Bounds(), img, crop, draw.Src, nil)
	var buf bytes.Buffer
	if err := png.Encode(&buf, dst); err != nil {
		return nil, "", err
	}
	sum := sha1.Sum(buf.Bytes())
	favCache.src, favCache.png, favCache.at = src, buf.Bytes(), time.Now()
	favCache.etag = `"` + hex.EncodeToString(sum[:8]) + `"`
	return favCache.png, favCache.etag, nil
}

// readAvatar 读头像原图：本站上传的照片直接读文件，其他本站路径读网页目录，外部网址去下载（最多 15MB）
func (a *App) readAvatar(src string) ([]byte, error) {
	if strings.HasPrefix(src, "/") && !strings.HasPrefix(src, "//") {
		p := strings.SplitN(src, "?", 2)[0]
		for _, dir := range []string{"large", "thumb"} {
			if prefix := "/uploads/" + dir + "/"; strings.HasPrefix(p, prefix) {
				return os.ReadFile(filepath.Join(a.dataDir, dir, filepath.Base(p)))
			}
		}
		full := filepath.Join(a.webDir, filepath.FromSlash(filepath.Clean("/"+p)))
		root, _ := filepath.Abs(a.webDir)
		if abs, _ := filepath.Abs(full); !strings.HasPrefix(abs, root+string(filepath.Separator)) {
			return nil, errors.New("avatar path outside web dir")
		}
		return os.ReadFile(full)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Get(src)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("avatar: HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 15<<20))
}
