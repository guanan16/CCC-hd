// Launcher for Fate/EXTRA CCC in PPSSPP Web HD: serves the emulator that is already built in this
// project on its usual address and opens the game in a fullscreen Chrome app window.
// Part of PPSSPP Web HD, GPL-2.0-or-later. See LICENSE.TXT.
package main

import (
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	defaultRoot = `A:\ppsspp-hd-textures`
	// The page's window title while it loads, followed by the way it starts, and once the title screen is up.
	gameTitle    = "Fate/EXTRA CCC"
	loadingMark  = gameTitle + " · "
	problemTitle = loadingMark + "需要處理"
	endTitle     = loadingMark + "結束" // The saves are stored and the window may go.
	// Chrome tells how to leave fullscreen during a new window's first five seconds.
	hintTime = 5800 * time.Millisecond
)

type options struct {
	normal, dev, library, serveOnly bool
	fast                            bool
	port, bench                     int
	root, profile, log              string
}

func parse(args []string) (options, error) {
	var o options
	f := flag.NewFlagSet("launcher", flag.ContinueOnError)
	f.SetOutput(new(strings.Builder))
	f.BoolVar(&o.normal, "normal", false, "")
	f.BoolVar(&o.dev, "dev", false, "")
	f.BoolVar(&o.library, "library", false, "")
	f.BoolVar(&o.fast, "fast", false, "") // Shows the game at once, with Chrome's hint on top.
	f.BoolVar(&o.serveOnly, "serve-only", false, "")
	f.IntVar(&o.port, "port", 8082, "") // Saves and packs belong to this exact address.
	f.IntVar(&o.bench, "bench", 0, "")
	f.StringVar(&o.root, "root", "", "")
	f.StringVar(&o.profile, "profile", "", "")
	f.StringVar(&o.log, "log", "", "")
	err := f.Parse(args)
	data := filepath.Join(os.Getenv("LOCALAPPDATA"), "PPSSPP-Web-HD")
	if o.profile == "" {
		o.profile = filepath.Join(data, "Chrome")
	}
	if o.log == "" {
		o.log = filepath.Join(data, "launcher.log")
	}
	return o, err
}

func (o options) base() string { return fmt.Sprintf("http://127.0.0.1:%d/", o.port) }

// url returns the page to open. The library and the developer mode keep Chrome's own window.
func (o options) url() string {
	switch {
	case o.library:
		return o.base()
	case o.dev:
		return o.base() + "?ccc=dev&dev=1"
	case o.normal:
		return o.base() + "?ccc=normal"
	}
	return o.base() + "?ccc=quick"
}

func (o options) immersive() bool { return !o.library && !o.dev }

// findRoot accepts the program anywhere inside the project, or on the desktop with the usual folder.
func findRoot(asked string) (string, error) {
	var tries []string
	if asked != "" {
		tries = []string{asked}
	} else {
		if exe, err := os.Executable(); err == nil {
			for dir := filepath.Dir(exe); ; dir = filepath.Dir(dir) {
				tries = append(tries, dir)
				if dir == filepath.Dir(dir) {
					break
				}
			}
		}
		tries = append(tries, defaultRoot)
	}
	for _, dir := range tries {
		if isFile(filepath.Join(dir, webFolder, "index.html")) && isFile(filepath.Join(dir, coreFolder, "build-wasm-release", "PPSSPPSDL.wasm")) {
			return dir, nil
		}
	}
	return "", errors.New("找不到模擬器檔案。\n\n應該在 " + tries[len(tries)-1] + "。")
}

func findChrome() (string, error) {
	for _, base := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
		if dir := os.Getenv(base); dir != "" {
			if exe := filepath.Join(dir, `Google`, `Chrome`, `Application`, `chrome.exe`); isFile(exe) {
				return exe, nil
			}
		}
	}
	return "", errors.New("找不到 Google Chrome。\n\n存檔和材質包都在 Chrome 裡，請先安裝 Google Chrome。")
}

func isFile(name string) bool {
	info, err := os.Stat(name)
	return err == nil && info.Mode().IsRegular()
}

func (o options) chromeArgs(at point) []string {
	args := []string{"--user-data-dir=" + o.profile, "--no-first-run", "--no-default-browser-check",
		"--force_high_performance_gpu", "--hide-crash-restore-bubble"}
	if !o.immersive() {
		return append(args, "--new-window", o.url())
	}
	return append(args,
		// Lets the title music start without a click, and keeps running below the start-up cover.
		"--autoplay-policy=no-user-gesture-required", "--disable-features=CalculateNativeWinOcclusion,Translate",
		"--disable-background-mode", fmt.Sprintf("--window-position=%d,%d", at.x, at.y), "--start-fullscreen", "--app="+o.url())
}

func (o options) note(format string, v ...any) {
	os.MkdirAll(filepath.Dir(o.log), 0o755)
	if info, err := os.Stat(o.log); err == nil && info.Size() > 1<<20 {
		os.Rename(o.log, o.log+".old")
	}
	f, err := os.OpenFile(o.log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s "+format+"\r\n", append([]any{time.Now().Format("2006-01-02 15:04:05.000")}, v...)...)
}

// prepare makes sure the address answers with this emulator. It returns the server when it had to
// start one; that server lives inside this program and ends with it.
func prepare(o options) (net.Listener, error) {
	if running(o.base()) {
		return nil, nil
	}
	root, err := findRoot(o.root)
	if err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", o.port))
	if err != nil {
		// Another start may have won the race.
		if running(o.base()) {
			return nil, nil
		}
		return nil, fmt.Errorf("連接埠 %d 被別的程式占用。\n\n請重新開機後再試一次。", o.port)
	}
	go serve(listener, root, o.port)
	return listener, nil
}

func main() {
	begin := time.Now()
	o, err := parse(os.Args[1:])
	if err != nil {
		showError("看不懂的啟動參數：" + err.Error())
		os.Exit(2)
	}
	if !o.normal && !o.dev && o.bench == 0 && shiftHeld() {
		o.library = true
	}
	if o.serveOnly {
		if server, err := prepare(o); err != nil || server == nil {
			showError(fmt.Sprint("伺服器沒有啟動：", err))
			os.Exit(1)
		}
		select {}
	}
	if o.bench > 0 {
		os.Exit(bench(o))
	}
	if _, err := play(o, begin, false); err != nil {
		o.note("error: %s", strings.ReplaceAll(err.Error(), "\n", " "))
		showError(err.Error())
		os.Exit(1)
	}
}

type result struct {
	way    string        // How the page started the game, as its title said.
	page   time.Duration // From the start until the page had painted.
	ready  time.Duration // Until the game's title screen took input. 0 when it never did.
	closed time.Duration // How long the window took to go away, bench only.
}

// play opens the game and stays until its window is gone, so the server and the cover end with it.
func play(o options, begin time.Time, closeWhenReady bool) (r result, err error) {
	release, first := claim(fmt.Sprintf("Local\\PPSSPP-Web-HD-CCC-%d", o.port))
	if !first {
		// The game is open or on its way: show it instead of starting a second one.
		for i := 0; i < 50; i++ {
			if w := findGame(); w != 0 {
				focusWindow(w)
				return r, nil
			}
			time.Sleep(200 * time.Millisecond)
		}
		return r, nil
	}
	defer release()
	if w := findGame(); w != 0 {
		focusWindow(w)
		return r, nil
	}
	chrome, err := findChrome()
	if err != nil {
		return r, err
	}
	at := cursorMonitor()
	var cover *cover
	if o.immersive() {
		cover = newCover(at)
		defer cover.fade()
	}
	server, err := prepare(o)
	if err != nil {
		return r, err
	}
	if server != nil {
		defer server.Close()
	}
	cmd := exec.Command(chrome, o.chromeArgs(at.point)...)
	if err = cmd.Start(); err != nil {
		return r, fmt.Errorf("Chrome 打不開：%w", err)
	}
	exited := make(chan struct{})
	go func() { cmd.Wait(); close(exited) }()

	if !o.immersive() {
		// The page needs this server while Chrome is open. When another Chrome took the page over, the
		// process ends at once, so the pages themselves are counted too.
		<-exited
		for server != nil && !openPages.idle(30*time.Second) {
			time.Sleep(time.Second)
		}
		return r, nil
	}

	var window handle
	for window == 0 {
		if window = findGame(); window != 0 {
			break
		}
		if time.Since(begin) > 60*time.Second {
			return r, errors.New("遊戲視窗沒有打開。\n\n請先關掉其他用同一個設定檔開著的遊戲視窗，再試一次。")
		}
		time.Sleep(20 * time.Millisecond)
	}
	r.page = time.Since(begin)
	focusWindow(window)
	o.note("window after %d ms", r.page.Milliseconds())
	way, ended := "", time.Time{}
	for windowOpen(window) {
		title := windowTitle(window)
		if strings.HasPrefix(title, loadingMark) {
			way = strings.TrimPrefix(title, loadingMark)
		}
		if title == gameTitle && r.ready == 0 {
			r.ready, r.way = time.Since(begin), way
			o.note("ready way=%q page=%dms title=%dms", r.way, r.page.Milliseconds(), r.ready.Milliseconds())
			if closeWhenReady {
				time.Sleep(2 * time.Second)
				start := time.Now()
				closeWindow(window)
				for windowOpen(window) && time.Since(start) < 30*time.Second {
					time.Sleep(20 * time.Millisecond)
				}
				r.closed = time.Since(start)
				break
			}
		}
		if title == endTitle && ended.IsZero() {
			ended = time.Now()
		}
		if !ended.IsZero() && time.Since(ended) > 300*time.Millisecond {
			closeWindow(window)
			ended = time.Now().Add(2 * time.Second)
		}
		// The page below is black as well until the game is there, so only Chrome's hint decides.
		if cover != nil && (title == problemTitle || o.fast && r.ready > 0 || time.Since(begin) > r.page+hintTime) {
			cover.fade()
			cover = nil
			focusWindow(window)
		}
		time.Sleep(20 * time.Millisecond)
	}
	// Chrome still writes its profile for a moment after its last window.
	select {
	case <-exited:
	case <-time.After(15 * time.Second):
	}
	for server != nil && !openPages.idle(0) {
		time.Sleep(200 * time.Millisecond)
	}
	return r, nil
}

// bench starts and closes the game several times and writes what it measured next to the log.
func bench(o options) int {
	path := filepath.Join(filepath.Dir(o.log), "launcher-test.txt")
	var out strings.Builder
	failed := 0
	fmt.Fprintf(&out, "CCC 啟動測試 %s\r\n", time.Now().Format("2006-01-02 15:04"))
	fmt.Fprintf(&out, "平常啟動時，黑幕會留到「頁面」之後 %.1f 秒，等 Chrome 的全螢幕提示消失。加 --fast 就不等。\r\n", hintTime.Seconds())
	for i := 1; i <= o.bench; i++ {
		r, err := play(o, time.Now(), true)
		time.Sleep(time.Second)
		left := profileProcesses(o.profile)
		if err != nil || r.ready == 0 || left > 0 {
			failed++
		}
		fmt.Fprintf(&out, "%2d  方式 %s  頁面 %.2f 秒  標題可操作 %.2f 秒  關閉 %.2f 秒  殘留 Chrome 程序 %d", i, r.way, r.page.Seconds(), r.ready.Seconds(), r.closed.Seconds(), left)
		if err != nil {
			fmt.Fprintf(&out, "  錯誤 %v", err)
		}
		out.WriteString("\r\n")
		os.WriteFile(path, []byte("\ufeff"+out.String()), 0o644)
	}
	fmt.Fprintf(&out, "失敗 %d / %d\r\n", failed, o.bench)
	os.WriteFile(path, []byte("\ufeff"+out.String()), 0o644)
	showText(path)
	return min(failed, 1)
}
