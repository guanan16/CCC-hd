package main

import (
	"io"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	webFolder  = "wasm-page/dist/ppsspp-web"
	coreFolder = "runtime"
)

// Windows can map .js to text/plain in the registry, so types are fixed here.
var types = map[string]string{
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
	".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm",
	".data": "application/octet-stream", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
	".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml",
}

// pages counts requests, so the program does not leave a page that is still loading.
type pages struct {
	mu   sync.Mutex
	busy int
	last time.Time
}

var openPages = &pages{last: time.Now()}

func (p *pages) change(n int) {
	p.mu.Lock()
	p.busy += n
	p.last = time.Now()
	p.mu.Unlock()
}

func (p *pages) idle(limit time.Duration) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.busy == 0 && time.Since(p.last) >= limit
}

// handler gives out the same files as server/serve.py: the built page first, then the core.
func handler(root string, port int) http.Handler {
	host := "127.0.0.1:" + strconv.Itoa(port)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Embedder-Policy", "require-corp")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		if r.Host != host {
			http.Error(w, "wrong host", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		openPages.change(1)
		defer openPages.change(-1)
		clean := path.Clean("/" + strings.ReplaceAll(r.URL.Path, `\`, "/"))
		if strings.Contains(clean, "/.") || strings.Contains(clean, ":") {
			http.NotFound(w, r)
			return
		}
		if clean == "/" {
			clean = "/index.html"
		}
		for _, folder := range []string{webFolder, coreFolder} {
			name := filepath.Join(root, filepath.FromSlash(folder), filepath.FromSlash(clean))
			file, err := os.Open(name)
			if err != nil {
				continue
			}
			info, err := file.Stat()
			if err != nil || !info.Mode().IsRegular() {
				file.Close()
				continue
			}
			defer file.Close()
			if kind := types[path.Ext(clean)]; kind != "" {
				h.Set("Content-Type", kind)
			}
			http.ServeContent(w, r, clean, info.ModTime(), file)
			return
		}
		http.NotFound(w, r)
	})
}

func serve(listener net.Listener, root string, port int) {
	server := http.Server{Handler: handler(root, port), ReadHeaderTimeout: 10 * time.Second}
	server.Serve(listener)
}

// running tells whether this emulator already answers, however it was started. Same test as open-hd.ps1.
func running(base string) bool {
	client := http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	res, err := client.Get(base + "texture-packs.js")
	if err != nil {
		return false
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return res.StatusCode == http.StatusOK && strings.Contains(string(body), "function mountZip(")
}
