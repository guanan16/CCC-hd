package main

import (
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

type handle = uintptr

type point struct{ x, y int32 }

type monitor struct {
	point
	w, h int32
}

type rect struct{ left, top, right, bottom int32 }

var (
	user32, gdi32, kernel32 = syscall.NewLazyDLL("user32.dll"), syscall.NewLazyDLL("gdi32.dll"), syscall.NewLazyDLL("kernel32.dll")

	enumWindows, getClassName, getWindowText = user32.NewProc("EnumWindows"), user32.NewProc("GetClassNameW"), user32.NewProc("GetWindowTextW")
	isWindow, isIconic, showWindow           = user32.NewProc("IsWindow"), user32.NewProc("IsIconic"), user32.NewProc("ShowWindow")
	setForeground, postMessage               = user32.NewProc("SetForegroundWindow"), user32.NewProc("PostMessageW")
	messageBox, getKeyState                  = user32.NewProc("MessageBoxW"), user32.NewProc("GetAsyncKeyState")
	registerClass, createWindow, defProc     = user32.NewProc("RegisterClassExW"), user32.NewProc("CreateWindowExW"), user32.NewProc("DefWindowProcW")
	setAlpha, destroyWindow, showCursor      = user32.NewProc("SetLayeredWindowAttributes"), user32.NewProc("DestroyWindow"), user32.NewProc("SetCursor")
	peekMessage, dispatchMessage             = user32.NewProc("PeekMessageW"), user32.NewProc("DispatchMessageW")
	getCursorPos, monitorFromPoint           = user32.NewProc("GetCursorPos"), user32.NewProc("MonitorFromPoint")
	getMonitorInfo, stockObject              = user32.NewProc("GetMonitorInfoW"), gdi32.NewProc("GetStockObject")
	createMutex                              = kernel32.NewProc("CreateMutexW")
)

func wide(s string) uintptr {
	p, _ := syscall.UTF16PtrFromString(s)
	return uintptr(unsafe.Pointer(p))
}

func showError(message string) {
	const iconError, foreground, topmost = 0x10, 0x10000, 0x40000
	messageBox.Call(0, wide(message), wide(gameTitle), iconError|foreground|topmost)
}

func showText(path string) { exec.Command("notepad.exe", path).Start() }

func shiftHeld() bool {
	const shift = 0x10
	r, _, _ := getKeyState.Call(shift)
	return r&0x8000 != 0
}

// claim holds a name for as long as this program plays, so a second start can see the first one.
func claim(name string) (release func(), first bool) {
	h, _, err := createMutex.Call(0, 0, wide(name))
	if h == 0 {
		return func() {}, true
	}
	release = func() { syscall.CloseHandle(syscall.Handle(h)) }
	if err == syscall.ERROR_ALREADY_EXISTS {
		release()
		return func() {}, false
	}
	return release, true
}

func text(proc *syscall.LazyProc, w handle) string {
	var b [256]uint16
	proc.Call(w, uintptr(unsafe.Pointer(&b[0])), uintptr(len(b)))
	return syscall.UTF16ToString(b[:])
}

func windowTitle(w handle) string { return text(getWindowText, w) }

// Callbacks are never freed by Go, so there is one for every search.
var (
	searchLock sync.Mutex
	found      handle
	search     = syscall.NewCallback(func(w handle, _ uintptr) uintptr {
		// An app window's title is the page's title alone; a tab would add the browser's name.
		if title := windowTitle(w); (title == gameTitle || strings.HasPrefix(title, loadingMark)) && text(getClassName, w) == "Chrome_WidgetWin_1" {
			found = w
			return 0
		}
		return 1
	})
)

func findGame() handle {
	searchLock.Lock()
	defer searchLock.Unlock()
	found = 0
	enumWindows.Call(search, 0)
	return found
}

func windowOpen(w handle) bool { r, _, _ := isWindow.Call(w); return r != 0 }

func closeWindow(w handle) {
	const wmClose = 0x10
	postMessage.Call(w, wmClose, 0, 0)
}

func focusWindow(w handle) {
	const restore = 9
	if r, _, _ := isIconic.Call(w); r != 0 {
		showWindow.Call(w, restore)
	}
	setForeground.Call(w)
}

// cursorMonitor is the screen the program was started on.
func cursorMonitor() monitor {
	var p point
	getCursorPos.Call(uintptr(unsafe.Pointer(&p)))
	const nearest = 2
	m, _, _ := monitorFromPoint.Call(uintptr(uint32(p.x))|uintptr(uint32(p.y))<<32, nearest)
	info := struct {
		size          uint32
		monitor, work rect
		flags         uint32
	}{size: 40}
	getMonitorInfo.Call(m, uintptr(unsafe.Pointer(&info)))
	return monitor{point{info.monitor.left, info.monitor.top}, info.monitor.right - info.monitor.left, info.monitor.bottom - info.monitor.top}
}

// cover is a plain black window above everything, from the double click until the page has taken over.
// It never takes the focus, and it is a touch short of opaque: Chrome stops drawing below an opaque window.
type cover struct {
	stop chan struct{}
	done chan struct{}
	once sync.Once
}

var coverProc = syscall.NewCallback(func(w handle, message uint32, a, b uintptr) uintptr {
	if message == 0x20 { // WM_SETCURSOR
		showCursor.Call(0)
		return 1
	}
	r, _, _ := defProc.Call(w, uintptr(message), a, b)
	return r
})

func newCover(at monitor) *cover {
	c := &cover{stop: make(chan struct{}), done: make(chan struct{})}
	go c.run(at)
	return c
}

func (c *cover) run(at monitor) {
	runtime.LockOSThread()
	defer close(c.done)
	brush, _, _ := stockObject.Call(4) // BLACK_BRUSH
	class := struct {
		size, style                        uint32
		proc                               uintptr
		extraClass, extraWindow            int32
		instance, icon, cursor, background uintptr
		menu, name                         uintptr
		small                              uintptr
	}{proc: coverProc, background: brush, name: wide("CCCLauncherCover")}
	class.size = uint32(unsafe.Sizeof(class))
	registerClass.Call(uintptr(unsafe.Pointer(&class)))
	const exStyle, popup = 0x8 | 0x80 | 0x80000 | 0x08000000, 0x80000000 // topmost, tool window, layered, no activate
	w, _, _ := createWindow.Call(exStyle, class.name, 0, popup, uintptr(at.x), uintptr(at.y), uintptr(at.w), uintptr(at.h), 0, 0, 0, 0)
	if w == 0 {
		return
	}
	defer destroyWindow.Call(w)
	alpha := func(a int) { setAlpha.Call(w, 0, uintptr(a), 2) }
	alpha(0)
	showWindow.Call(w, 4) // without activating
	const full, step = 254, 16 * time.Millisecond
	pump := func() {
		var message [64]byte
		for {
			if r, _, _ := peekMessage.Call(uintptr(unsafe.Pointer(&message[0])), 0, 0, 0, 1); r == 0 {
				return
			}
			dispatchMessage.Call(uintptr(unsafe.Pointer(&message[0])))
		}
	}
	for start := time.Now(); time.Since(start) < 200*time.Millisecond; time.Sleep(step) {
		alpha(int(full * time.Since(start) / (200 * time.Millisecond)))
		pump()
	}
	alpha(full)
	for waiting := true; waiting; {
		select {
		case <-c.stop:
			waiting = false
		case <-time.After(step):
			pump()
		}
	}
	for start := time.Now(); time.Since(start) < 350*time.Millisecond; time.Sleep(step) {
		alpha(full - int(full*time.Since(start)/(350*time.Millisecond)))
		pump()
	}
}

func (c *cover) fade() {
	if c == nil {
		return
	}
	c.once.Do(func() { close(c.stop) })
	<-c.done
}

// profileProcesses counts the Chrome processes that still use the game's profile. The browser process
// is the only one with a message window named after the profile, and its helpers cannot outlive it.
func profileProcesses(profile string) int {
	for i := 0; i < 20; i++ {
		w, _, _ := user32.NewProc("FindWindowExW").Call(^uintptr(2), 0, wide("Chrome_MessageWindow"), wide(profile))
		if w == 0 {
			return 0
		}
		time.Sleep(500 * time.Millisecond)
	}
	return 1
}
