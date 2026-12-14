package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"
)

// Site 是前台显示的文字和链接，在后台的 Site 面板里修改，整体存成一行 JSON
type Site struct {
	Avatar      string `json:"avatar"`      // 头像图片地址（照片墙第一格）
	Name        string `json:"name"`        // 署名：页脚 “© 年份 Name”、头像的替代文字
	Wordmark    string `json:"wordmark"`    // 背后的大字
	Title       string `json:"title"`       // 浏览器标签页标题
	Description string `json:"description"` // 搜索引擎 / 分享时的简介
	About       string `json:"about"`       // About 段落
	Links       []Link `json:"links"`       // Contact 下的链接，按顺序显示
}

type Link struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

func defaultSite() Site {
	return Site{
		Avatar:      "https://picsum.photos/seed/ricky-avatar/400/400",
		Name:        "Ricky",
		Wordmark:    "R1cky",
		Title:       "Ricky — Exploring and feeling",
		Description: "Photography by Ricky: cities, meals, quiet nature, and the real places behind anime.",
		About:       "Hi, I'm Ricky. I take photos wherever I travel: the food I eat, the cities I wander, quiet corners of nature, and real places from the anime I love.",
		Links: []Link{
			{Label: "Email", URL: "mailto:hello@example.com"},
			{Label: "Instagram", URL: "https://instagram.com/"},
			{Label: "GitHub", URL: "https://github.com/"},
		},
	}
}

const siteSchema = `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`

func (db *DB) GetSite() (Site, error) {
	s := defaultSite()
	var raw string
	err := db.QueryRow(`SELECT value FROM settings WHERE key = 'site'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		return defaultSite(), nil
	}
	return s, nil
}

func (db *DB) SaveSite(s Site) error {
	b, _ := json.Marshal(s)
	_, err := db.Exec(`INSERT INTO settings (key, value) VALUES ('site', ?)
	  ON CONFLICT(key) DO UPDATE SET value = excluded.value`, string(b))
	return err
}

// clean 去空白、限长度；链接只允许 http / https / mailto（防止 javascript: 之类的链接），
// 只写了邮箱地址的自动补成 mailto:
func (s *Site) clean() error {
	limit := func(p *string, n int) {
		*p = strings.TrimSpace(*p)
		for utf8.RuneCountInString(*p) > n {
			r := []rune(*p)
			*p = string(r[:n])
		}
	}
	limit(&s.Avatar, 500)
	if s.Avatar == "" {
		s.Avatar = defaultSite().Avatar
	}
	// 头像：完整的 http(s) 网址，或本站路径（以 / 开头，比如 /uploads/large/xxx.jpg）
	if u, err := url.Parse(s.Avatar); err != nil ||
		!((u.Scheme == "http" || u.Scheme == "https") && u.Host != "" ||
			u.Scheme == "" && u.Host == "" && strings.HasPrefix(s.Avatar, "/") && !strings.HasPrefix(s.Avatar, "//")) {
		return errors.New("Avatar URL must start with https://, http:// or /")
	}
	limit(&s.Name, 60)
	limit(&s.Wordmark, 24)
	limit(&s.Title, 120)
	limit(&s.Description, 300)
	limit(&s.About, 2000)
	if s.Wordmark == "" {
		return errors.New("Wordmark can't be empty")
	}
	if len(s.Links) > 12 {
		return errors.New("At most 12 links")
	}
	links := s.Links[:0]
	for _, l := range s.Links {
		limit(&l.Label, 40)
		limit(&l.URL, 500)
		if l.URL == "" && l.Label == "" {
			continue
		}
		if l.URL == "" {
			return errors.New("Link \"" + l.Label + "\" has no URL")
		}
		if !strings.Contains(l.URL, "://") && !strings.HasPrefix(strings.ToLower(l.URL), "mailto:") && strings.Contains(l.URL, "@") {
			l.URL = "mailto:" + l.URL
		}
		u, err := url.Parse(l.URL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https" && u.Scheme != "mailto") {
			return errors.New("Link \"" + l.Label + "\" must start with https://, http:// or mailto:")
		}
		if l.Label == "" {
			l.Label = l.URL
		}
		links = append(links, l)
	}
	s.Links = links
	return nil
}

func (a *App) getSite(w http.ResponseWriter, r *http.Request) {
	s, err := a.db.GetSite()
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, 200, s)
}

// favicon：网站图标就是 Site Info 里设置的头像——跳转到头像地址，改了头像图标就跟着变。
// 头像地址在保存时已校验过（只能是 http(s) 网址或本站路径），这里不会跳到别的协议。
func (a *App) favicon(w http.ResponseWriter, r *http.Request) {
	s, err := a.db.GetSite()
	if err != nil || s.Avatar == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.Redirect(w, r, s.Avatar, http.StatusFound)
}

func (a *App) saveSite(w http.ResponseWriter, r *http.Request) {
	var s Site
	if err := readJSON(r, &s); err != nil {
		writeErr(w, 400, "Bad request")
		return
	}
	if err := s.clean(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if err := a.db.SaveSite(s); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, s)
}
