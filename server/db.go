package main

import (
	"database/sql"
	"encoding/json"
	"time"

	_ "modernc.org/sqlite"
)

// Meta 是可在前台展示、可手动修改的元信息
type Meta struct {
	Camera   string `json:"camera"`
	Lens     string `json:"lens"`
	Focal    string `json:"focal"`
	Aperture string `json:"aperture"`
	Shutter  string `json:"shutter"`
	ISO      string `json:"iso"`
	TakenAt  string `json:"takenAt"`
}

type Photo struct {
	ID          int64     `json:"id"`
	File        string    `json:"file"`
	Width       int       `json:"w"`
	Height      int       `json:"h"`
	Title       string    `json:"title"`
	Place       string    `json:"place"`
	Series      string    `json:"series"`
	Published   bool      `json:"published"`
	SortOrder   int       `json:"sortOrder"`
	Placeholder string    `json:"placeholder"`
	CreatedAt   time.Time `json:"createdAt"`
	Meta
	Exif Meta `json:"exif"` // 上传时自动提取的原始值，用于“恢复 EXIF”
}

type DB struct{ *sql.DB }

const schema = `
CREATE TABLE IF NOT EXISTS photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  file       TEXT NOT NULL UNIQUE,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  place      TEXT NOT NULL DEFAULT '',
  series     TEXT NOT NULL DEFAULT '',
  camera     TEXT NOT NULL DEFAULT '',
  lens       TEXT NOT NULL DEFAULT '',
  focal      TEXT NOT NULL DEFAULT '',
  aperture   TEXT NOT NULL DEFAULT '',
  shutter    TEXT NOT NULL DEFAULT '',
  iso        TEXT NOT NULL DEFAULT '',
  taken_at   TEXT NOT NULL DEFAULT '',
  exif_json  TEXT NOT NULL DEFAULT '{}',
  published  INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  placeholder TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_photos_order ON photos(sort_order, id);
`

func OpenDB(path string) (*DB, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // SQLite 单写者，串行化最简单可靠
	if _, err := db.Exec(schema + siteSchema); err != nil {
		return nil, err
	}
	// 旧库升级：补上 placeholder 列
	var n int
	db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('photos') WHERE name = 'placeholder'`).Scan(&n)
	if n == 0 {
		if _, err := db.Exec(`ALTER TABLE photos ADD COLUMN placeholder TEXT NOT NULL DEFAULT ''`); err != nil {
			return nil, err
		}
	}
	return &DB{db}, nil
}

const cols = `id, file, width, height, title, place, series, camera, lens, focal, aperture, shutter, iso, taken_at, exif_json, published, sort_order, created_at, placeholder`

func scanPhoto(row interface{ Scan(...any) error }) (Photo, error) {
	var p Photo
	var exifJSON, created string
	err := row.Scan(&p.ID, &p.File, &p.Width, &p.Height, &p.Title, &p.Place, &p.Series,
		&p.Camera, &p.Lens, &p.Focal, &p.Aperture, &p.Shutter, &p.ISO, &p.TakenAt,
		&exifJSON, &p.Published, &p.SortOrder, &created, &p.Placeholder)
	if err != nil {
		return p, err
	}
	json.Unmarshal([]byte(exifJSON), &p.Exif)
	p.CreatedAt, _ = time.Parse(time.RFC3339, created)
	return p, nil
}

func (db *DB) List(onlyPublished bool) ([]Photo, error) {
	q := `SELECT ` + cols + ` FROM photos`
	if onlyPublished {
		q += ` WHERE published = 1`
	}
	q += ` ORDER BY sort_order, id DESC`
	rows, err := db.Query(q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Photo{}
	for rows.Next() {
		p, err := scanPhoto(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (db *DB) Get(id int64) (Photo, error) {
	return scanPhoto(db.QueryRow(`SELECT `+cols+` FROM photos WHERE id = ?`, id))
}

// Insert 新照片排在最前面
func (db *DB) Insert(p *Photo) error {
	exifJSON, _ := json.Marshal(p.Exif)
	res, err := db.Exec(`INSERT INTO photos
	  (file, width, height, title, place, series, camera, lens, focal, aperture, shutter, iso, taken_at, exif_json, published, sort_order, created_at, placeholder)
	  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, (SELECT COALESCE(MIN(sort_order), 0) - 1 FROM photos), ?, ?)`,
		p.File, p.Width, p.Height, p.Title, p.Place, p.Series,
		p.Camera, p.Lens, p.Focal, p.Aperture, p.Shutter, p.ISO, p.TakenAt,
		string(exifJSON), p.Published, time.Now().UTC().Format(time.RFC3339), p.Placeholder)
	if err != nil {
		return err
	}
	p.ID, _ = res.LastInsertId()
	return nil
}

func (db *DB) Update(id int64, p Photo) error {
	res, err := db.Exec(`UPDATE photos SET title=?, place=?, series=?, camera=?, lens=?, focal=?, aperture=?, shutter=?, iso=?, taken_at=?, published=? WHERE id=?`,
		p.Title, p.Place, p.Series, p.Camera, p.Lens, p.Focal, p.Aperture, p.Shutter, p.ISO, p.TakenAt, p.Published, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// MissingPlaceholders 返回还没有占位色块的照片（id → 文件名）
func (db *DB) MissingPlaceholders() (map[int64]string, error) {
	rows, err := db.Query(`SELECT id, file FROM photos WHERE placeholder = ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var file string
		if err := rows.Scan(&id, &file); err != nil {
			return nil, err
		}
		out[id] = file
	}
	return out, rows.Err()
}

func (db *DB) SetPlaceholder(id int64, ph string) error {
	_, err := db.Exec(`UPDATE photos SET placeholder = ? WHERE id = ?`, ph, id)
	return err
}

func (db *DB) Delete(id int64) error {
	_, err := db.Exec(`DELETE FROM photos WHERE id = ?`, id)
	return err
}

func (db *DB) Reorder(ids []int64) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE photos SET sort_order = ? WHERE id = ?`, i, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}
