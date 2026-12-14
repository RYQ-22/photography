package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const maxUpload = 60 << 20 // 单张原图上限 60MB

// ---------- 公开接口 ----------

type publicPhoto struct {
	ID      int64  `json:"id"`
	Src     string `json:"src"`
	Full    string `json:"full"`
	W       int    `json:"w"`
	H       int    `json:"h"`
	Title   string `json:"title"`
	Place   string `json:"place"`
	Series  string `json:"series"`
	TakenAt string `json:"takenAt"`
	Ph      string `json:"ph"` // 占位色块，见 Placeholder
	Exif    struct {
		Camera string `json:"camera"`
		Lens   string `json:"lens"`
		Focal  string `json:"focal"`
		F      string `json:"f"`
		S      string `json:"s"`
		ISO    string `json:"iso"`
	} `json:"exif"`
}

func (a *App) listPublic(w http.ResponseWriter, r *http.Request) {
	list, err := a.db.List(true)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	out := make([]publicPhoto, 0, len(list))
	for _, p := range list {
		pp := publicPhoto{
			ID: p.ID, Src: "/uploads/thumb/" + p.File, Full: "/uploads/large/" + p.File,
			W: p.Width, H: p.Height, Title: p.Title, Place: p.Place, Series: p.Series, TakenAt: p.TakenAt, Ph: p.Placeholder,
		}
		pp.Exif.Camera, pp.Exif.Lens, pp.Exif.Focal = p.Camera, p.Lens, p.Focal
		pp.Exif.F, pp.Exif.S, pp.Exif.ISO = p.Aperture, p.Shutter, p.ISO
		out = append(out, pp)
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, 200, out)
}

// ---------- 管理接口 ----------

func (a *App) listAdmin(w http.ResponseWriter, r *http.Request) {
	list, err := a.db.List(false)
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, list)
}

// upload 接收单个文件（字段名 file），保存原图、生成大图和缩略图、提取 EXIF 写入数据库
func (a *App) upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload+1<<20)
	file, hdr, err := r.FormFile("file")
	if err != nil {
		writeErr(w, 400, "No file received, or the file is over 60 MB")
		return
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		writeErr(w, 400, "Could not read the file")
		return
	}

	a.proc <- struct{}{}
	defer func() { <-a.proc }()

	name := randomName()
	ext := strings.ToLower(filepath.Ext(hdr.Filename))
	if ext == "" || len(ext) > 6 {
		ext = ".bin"
	}
	jpg := name + ".jpg"
	largePath := filepath.Join(a.dataDir, "large", jpg)
	thumbPath := filepath.Join(a.dataDir, "thumb", jpg)
	origPath := filepath.Join(a.dataDir, "originals", name+ext)

	res, err := Process(data, largePath, thumbPath)
	if err != nil {
		os.Remove(largePath)
		os.Remove(thumbPath)
		var ue UnsupportedError
		if errors.As(err, &ue) {
			writeErr(w, 415, err.Error())
			return
		}
		writeErr(w, 500, err.Error())
		return
	}
	if err := os.WriteFile(origPath, data, 0o644); err != nil {
		log.Printf("save original: %v", err)
	}

	p := Photo{
		File: jpg, Width: res.Width, Height: res.Height,
		Title:     strings.TrimSuffix(hdr.Filename, filepath.Ext(hdr.Filename)),
		Published: true,
		Meta:      res.Meta,
		Exif:      res.Meta,

		Placeholder: res.Placeholder,
	}
	if err := a.db.Insert(&p); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	saved, _ := a.db.Get(p.ID)
	writeJSON(w, 201, saved)
}

func (a *App) update(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var p Photo
	if err := readJSON(r, &p); err != nil {
		writeErr(w, 400, "Bad request")
		return
	}
	trim(&p.Title, &p.Place, &p.Series, &p.Camera, &p.Lens, &p.Focal, &p.Aperture, &p.Shutter, &p.ISO, &p.TakenAt)
	if err := a.db.Update(id, p); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, 404, "Photo not found")
			return
		}
		writeErr(w, 500, err.Error())
		return
	}
	saved, _ := a.db.Get(id)
	writeJSON(w, 200, saved)
}

func (a *App) resetExif(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	p, err := a.db.Get(id)
	if err != nil {
		writeErr(w, 404, "Photo not found")
		return
	}
	p.Meta = p.Exif
	if err := a.db.Update(id, p); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	saved, _ := a.db.Get(id)
	writeJSON(w, 200, saved)
}

func (a *App) remove(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	p, err := a.db.Get(id)
	if err != nil {
		writeErr(w, 404, "Photo not found")
		return
	}
	if err := a.db.Delete(id); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	base := strings.TrimSuffix(p.File, ".jpg")
	os.Remove(filepath.Join(a.dataDir, "large", p.File))
	os.Remove(filepath.Join(a.dataDir, "thumb", p.File))
	if m, _ := filepath.Glob(filepath.Join(a.dataDir, "originals", base+".*")); len(m) > 0 {
		for _, f := range m {
			os.Remove(f)
		}
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) reorder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []int64 `json:"ids"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, 400, "Bad request")
		return
	}
	if err := a.db.Reorder(body.IDs); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---------- 工具 ----------

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeErr(w, 400, "Invalid id")
		return 0, false
	}
	return id, true
}

func randomName() string {
	b := make([]byte, 10)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func trim(ss ...*string) {
	for _, s := range ss {
		*s = strings.TrimSpace(*s)
	}
}

func readJSON(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}
