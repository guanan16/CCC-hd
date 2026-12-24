package main

import (
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// project makes a folder that looks like the built project.
func project(t *testing.T) string {
	root := t.TempDir()
	for name, text := range map[string]string{
		webFolder + "/index.html":                         "home",
		webFolder + "/texture-packs.js":                   "function mountZip(",
		coreFolder + "/build-wasm-release/PPSSPPSDL.wasm": "core",
		"secret.txt": "no", webFolder + "/.hidden": "no",
	} {
		name = filepath.Join(root, filepath.FromSlash(name))
		os.MkdirAll(filepath.Dir(name), 0o755)
		os.WriteFile(name, []byte(text), 0o644)
	}
	return root
}

func TestHandler(t *testing.T) {
	h := handler(project(t), 8082)
	for _, c := range []struct {
		method, host, path string
		status             int
		kind, body         string
	}{
		{"GET", "127.0.0.1:8082", "/", 200, "text/html", "home"},
		{"GET", "127.0.0.1:8082", "/texture-packs.js", 200, "text/javascript", "mountZip"},
		{"GET", "127.0.0.1:8082", "/build-wasm-release/PPSSPPSDL.wasm", 200, "application/wasm", "core"},
		{"GET", "127.0.0.1:8082", "/build-wasm-release", 404, "", ""},
		{"GET", "127.0.0.1:8082", "/../../secret.txt", 404, "", ""},
		{"GET", "127.0.0.1:8082", `/..\..\secret.txt`, 404, "", ""},
		{"GET", "127.0.0.1:8082", "/.hidden", 404, "", ""},
		{"GET", "127.0.0.1:8082", "/c:/windows/win.ini", 404, "", ""},
		{"GET", "evil.test", "/", 403, "", ""},
		{"POST", "127.0.0.1:8082", "/", 405, "", ""},
	} {
		r := httptest.NewRequest(c.method, "http://"+c.host+"/", nil)
		r.URL.Path = c.path
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.status || !strings.HasPrefix(w.Header().Get("Content-Type"), c.kind) || !strings.Contains(w.Body.String(), c.body) || w.Header().Get("Cross-Origin-Embedder-Policy") != "require-corp" {
			t.Errorf("%+v: got %d %v", c, w.Code, w.Header())
		}
	}
	if !openPages.idle(0) {
		t.Error("finished requests still count")
	}
}

func TestPrepare(t *testing.T) {
	// Another program on the port must be reported, not taken for the emulator.
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	o := options{port: other.Listener.Addr().(*net.TCPAddr).Port, root: project(t)}
	if server, err := prepare(o); err == nil || server != nil || !strings.Contains(err.Error(), "占用") {
		t.Fatal(server, err)
	}
	free, _ := net.Listen("tcp", "127.0.0.1:0")
	o.port = free.Addr().(*net.TCPAddr).Port
	free.Close()
	server, err := prepare(o)
	if err != nil || server == nil {
		t.Fatal(server, err)
	}
	defer server.Close()
	if again, err := prepare(o); err != nil || again != nil {
		t.Fatal("a running server must be used as it is", again, err)
	}
	if _, err := findRoot(t.TempDir()); err == nil {
		t.Fatal("a folder without the emulator was accepted")
	}
}

func TestOptions(t *testing.T) {
	t.Setenv("LOCALAPPDATA", filepath.Join("C:", "me"))
	for _, c := range []struct {
		args, url string
		app       bool
	}{
		{"", "http://127.0.0.1:8082/?ccc=quick", true},
		{"--normal", "http://127.0.0.1:8082/?ccc=normal", true},
		{"--dev", "http://127.0.0.1:8082/?ccc=dev&dev=1", false},
		{"--library", "http://127.0.0.1:8082/", false},
		{"--port 9000", "http://127.0.0.1:9000/?ccc=quick", true},
	} {
		o, err := parse(strings.Fields(c.args))
		args := strings.Join(o.chromeArgs(point{}), "\n")
		if err != nil || o.url() != c.url || strings.Contains(args, "--app=") != c.app || !strings.Contains(args, filepath.Join("me", "PPSSPP-Web-HD", "Chrome")) {
			t.Errorf("%q: %v %s", c.args, err, args)
		}
	}
	if _, err := parse([]string{"--what"}); err == nil {
		t.Error("an unknown option was accepted")
	}
}
