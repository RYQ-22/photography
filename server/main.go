package main

import (
	"crypto/rand"
	"encoding/hex"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type App struct {
	db       *DB
	dataDir  string
	webDir   string
	password string
	sessions *Sessions
	proc     chan struct{} // 限制同时处理的图片数量，控制内存
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	dataDir := flag.String("data", "data", "directory for database and uploaded images")
	webDir := flag.String("web", "web", "directory of the static frontend")
	flag.Parse()

	for _, d := range []string{"", "originals", "large", "thumb"} {
		if err := os.MkdirAll(filepath.Join(*dataDir, d), 0o755); err != nil {
			log.Fatal(err)
		}
	}

	db, err := OpenDB(filepath.Join(*dataDir, "photos.db"))
	if err != nil {
		log.Fatal(err)
	}

	app := &App{
		db:       db,
		dataDir:  *dataDir,
		webDir:   *webDir,
		password: adminPassword(*dataDir),
		sessions: NewSessions(),
		proc:     make(chan struct{}, 2),
	}
	app.backfillPlaceholders()

	log.Printf("listening on http://localhost%s  (admin: /admin/)", *addr)
	log.Fatal(http.ListenAndServe(*addr, app.routes()))
}

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()

	// 公开
	mux.HandleFunc("GET /api/photos", a.listPublic)
	mux.HandleFunc("GET /api/site", a.getSite)
	mux.HandleFunc("GET /favicon.ico", a.favicon)
	mux.HandleFunc("GET /favicon.png", a.favicon)
	mux.Handle("GET /uploads/large/", http.StripPrefix("/uploads/large/", noDir(http.FileServer(http.Dir(filepath.Join(a.dataDir, "large"))))))
	mux.Handle("GET /uploads/thumb/", http.StripPrefix("/uploads/thumb/", noDir(http.FileServer(http.Dir(filepath.Join(a.dataDir, "thumb"))))))

	// 登录
	mux.HandleFunc("POST /api/admin/login", a.login)
	mux.HandleFunc("POST /api/admin/logout", a.logout)

	// 管理（需要登录）
	mux.Handle("GET /api/admin/me", a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })))
	mux.Handle("GET /api/admin/photos", a.auth(http.HandlerFunc(a.listAdmin)))
	mux.Handle("POST /api/admin/photos", a.auth(http.HandlerFunc(a.upload)))
	mux.Handle("PUT /api/admin/photos/{id}", a.auth(http.HandlerFunc(a.update)))
	mux.Handle("DELETE /api/admin/photos/{id}", a.auth(http.HandlerFunc(a.remove)))
	mux.Handle("POST /api/admin/photos/{id}/reset-exif", a.auth(http.HandlerFunc(a.resetExif)))
	mux.Handle("PUT /api/admin/order", a.auth(http.HandlerFunc(a.reorder)))
	mux.Handle("PUT /api/admin/site", a.auth(http.HandlerFunc(a.saveSite)))

	// 前台 + 后台静态页面
	mux.Handle("GET /", noDir(http.FileServer(http.Dir(a.webDir))))
	return mux
}

// 禁止列目录；同时关闭缓存，方便开发时刷新即见
func noDir(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "" || (strings.HasSuffix(p, "/") && p != "/" && p != "/admin/") {
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/uploads/") || strings.HasSuffix(r.URL.Path, ".jpg") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		h.ServeHTTP(w, r)
	})
}

// 管理密码：优先读环境变量 ADMIN_PASSWORD；否则在数据目录生成一个随机密码文件
func adminPassword(dataDir string) string {
	if p := os.Getenv("ADMIN_PASSWORD"); p != "" {
		return p
	}
	f := filepath.Join(dataDir, "admin-password.txt")
	if b, err := os.ReadFile(f); err == nil && len(strings.TrimSpace(string(b))) > 0 {
		log.Printf("admin password: read from %s", f)
		return strings.TrimSpace(string(b))
	}
	buf := make([]byte, 9)
	rand.Read(buf)
	p := hex.EncodeToString(buf)
	if err := os.WriteFile(f, []byte(p+"\n"), 0o600); err != nil {
		log.Fatal(err)
	}
	log.Printf("admin password: generated and saved to %s (set ADMIN_PASSWORD to override)", f)
	return p
}

// backfillPlaceholders 给旧照片补算占位色块，只在启动时跑一次
func (a *App) backfillPlaceholders() {
	missing, err := a.db.MissingPlaceholders()
	if err != nil {
		log.Printf("placeholders: %v", err)
		return
	}
	for id, file := range missing {
		ph, err := PlaceholderFromFile(filepath.Join(a.dataDir, "thumb", file))
		if err != nil {
			log.Printf("placeholder %s: %v", file, err)
			continue
		}
		if err := a.db.SetPlaceholder(id, ph); err != nil {
			log.Printf("placeholder %s: %v", file, err)
		}
	}
	if len(missing) > 0 {
		log.Printf("placeholders: backfilled %d photo(s)", len(missing))
	}
}
