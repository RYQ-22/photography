package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"math"
	"math/big"
	"os"
	"strings"
	"time"

	"github.com/rwcarlsen/goexif/exif"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	largeEdge = 2400 // 灯箱大图长边
	thumbEdge = 1000 // 网格缩略图长边
	phEdge    = 10   // 占位色块长边
)

// UnsupportedError 表示文件格式无法处理，消息直接展示给后台用户
type UnsupportedError string

func (e UnsupportedError) Error() string { return string(e) }

type Processed struct {
	Width, Height int
	Meta          Meta
	Placeholder   string
}

// Process 解码原图 → 按 EXIF 方向校正 → 生成大图与缩略图（重新编码为 JPEG，同时去掉 GPS 等元数据）
func Process(data []byte, largePath, thumbPath string) (*Processed, error) {
	if isHEIC(data) {
		return nil, UnsupportedError("HEIC is not supported yet; export it as JPEG first")
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, UnsupportedError("Unrecognized image format (JPEG / PNG / WebP supported)")
	}

	meta, orient := readExif(data)

	large := fit(src, largeEdge)
	large = orientate(large, orient)
	thumb := fit(large, thumbEdge)

	if err := writeJPEG(largePath, large, 86); err != nil {
		return nil, err
	}
	if err := writeJPEG(thumbPath, thumb, 82); err != nil {
		return nil, err
	}
	b := large.Bounds()
	return &Processed{Width: b.Dx(), Height: b.Dy(), Meta: meta, Placeholder: Placeholder(thumb)}, nil
}

func isHEIC(b []byte) bool {
	if len(b) < 12 || string(b[4:8]) != "ftyp" {
		return false
	}
	brand := string(b[8:12])
	return strings.HasPrefix(brand, "hei") || strings.HasPrefix(brand, "hev") || brand == "mif1" || brand == "msf1"
}

// fit 等比缩放到长边不超过 edge（不放大）
func fit(src image.Image, edge int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if long := max(w, h); long > edge {
		s := float64(edge) / float64(long)
		w, h = max(1, int(math.Round(float64(w)*s))), max(1, int(math.Round(float64(h)*s)))
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, b, draw.Src, nil)
	return dst
}

// orientate 按 EXIF Orientation(1-8) 旋转/翻转
func orientate(src *image.RGBA, o int) *image.RGBA {
	if o < 2 || o > 8 {
		return src
	}
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	dw, dh := w, h
	if o >= 5 {
		dw, dh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			si := src.PixOffset(x, y)
			di := dst.PixOffset(dx, dy)
			copy(dst.Pix[di:di+4], src.Pix[si:si+4])
		}
	}
	return dst
}

// Placeholder 把图缩成长边 10px 的色块，编码为 base64：[宽][高][R G B …]。
// 只有两三百字节，直接放在照片列表里；前台画到 canvas 上再模糊放大，网速慢时先有个轮廓。
func Placeholder(img image.Image) string {
	s := fit(img, phEdge)
	w, h := s.Bounds().Dx(), s.Bounds().Dy()
	buf := make([]byte, 2, 2+w*h*3)
	buf[0], buf[1] = byte(w), byte(h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := s.PixOffset(x, y)
			buf = append(buf, s.Pix[i], s.Pix[i+1], s.Pix[i+2])
		}
	}
	return base64.StdEncoding.EncodeToString(buf)
}

// PlaceholderFromFile 用已生成的缩略图补算占位色块（给加这个功能之前上传的照片用）
func PlaceholderFromFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	img, err := jpeg.Decode(f)
	if err != nil {
		return "", err
	}
	return Placeholder(img), nil
}

func writeJPEG(path string, img image.Image, q int) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	if err := jpeg.Encode(f, img, &jpeg.Options{Quality: q}); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// ---------- EXIF ----------

func readExif(data []byte) (Meta, int) {
	var m Meta
	x, err := exif.Decode(bytes.NewReader(data))
	if x == nil || (err != nil && exif.IsCriticalError(err)) {
		return m, 1
	}
	str := func(f exif.FieldName) string {
		t, err := x.Get(f)
		if err != nil {
			return ""
		}
		s, err := t.StringVal()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(strings.Trim(s, "\x00"))
	}
	rat := func(f exif.FieldName) *big.Rat {
		t, err := x.Get(f)
		if err != nil {
			return nil
		}
		r, err := t.Rat(0)
		if err != nil || r.Sign() == 0 {
			return nil
		}
		return r
	}
	integer := func(f exif.FieldName) int {
		t, err := x.Get(f)
		if err != nil {
			return 0
		}
		v, err := t.Int(0)
		if err != nil {
			return 0
		}
		return v
	}

	m.Camera = cameraName(str(exif.Make), str(exif.Model))
	m.Lens = str(exif.LensModel)

	if mm := integer(exif.FocalLengthIn35mmFilm); mm > 0 {
		m.Focal = fmt.Sprintf("%dmm", mm)
	} else if r := rat(exif.FocalLength); r != nil {
		f, _ := r.Float64()
		m.Focal = fmt.Sprintf("%smm", trimFloat(f, 0))
	}
	if r := rat(exif.FNumber); r != nil {
		f, _ := r.Float64()
		m.Aperture = "f/" + trimFloat(f, 1)
	}
	if r := rat(exif.ExposureTime); r != nil {
		m.Shutter = shutter(r)
	}
	if iso := integer(exif.ISOSpeedRatings); iso > 0 {
		m.ISO = fmt.Sprint(iso)
	}
	if t, err := x.DateTime(); err == nil {
		m.TakenAt = t.Format("2006-01-02 15:04")
	} else if s := str(exif.DateTimeOriginal); s != "" {
		if t, err := time.Parse("2006:01:02 15:04:05", s); err == nil {
			m.TakenAt = t.Format("2006-01-02 15:04")
		}
	}

	orient := integer(exif.Orientation)
	if orient == 0 {
		orient = 1
	}
	return m, orient
}

var makeNames = map[string]string{
	"SONY": "Sony", "NIKON CORPORATION": "Nikon", "NIKON": "Nikon", "CANON": "Canon",
	"FUJIFILM": "Fujifilm", "OLYMPUS CORPORATION": "Olympus", "OM DIGITAL SOLUTIONS": "OM System",
	"PANASONIC": "Panasonic", "LEICA CAMERA AG": "Leica", "RICOH IMAGING COMPANY, LTD.": "Ricoh",
	"APPLE": "Apple", "GOOGLE": "Google", "SAMSUNG": "Samsung", "XIAOMI": "Xiaomi", "HUAWEI": "Huawei",
	"DJI": "DJI", "HASSELBLAD": "Hasselblad",
}

// cameraName 合成机身名：避免 "Canon Canon EOS R6" 这类重复；iPhone 只显示型号
func cameraName(make, model string) string {
	if model == "" {
		return ""
	}
	mk := make
	if n, ok := makeNames[strings.ToUpper(make)]; ok {
		mk = n
	}
	if mk == "" || mk == "Apple" || strings.Contains(strings.ToUpper(model), strings.ToUpper(strings.Fields(mk)[0])) {
		return model
	}
	return mk + " " + model
}

func shutter(r *big.Rat) string {
	f, _ := r.Float64()
	if f >= 1 {
		return trimFloat(f, 1)
	}
	return fmt.Sprintf("1/%d", int(math.Round(1/f)))
}

func trimFloat(f float64, prec int) string {
	s := fmt.Sprintf("%.*f", prec, f)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}
	return s
}
