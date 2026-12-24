//go:build !windows

package main

import (
	"os"
	"os/exec"
)

// Enough of the Windows side to run the tests elsewhere.
type handle = uintptr
type point struct{ x, y int32 }
type monitor struct {
	point
	w, h int32
}
type cover struct{}

func showError(message string)    { os.Stderr.WriteString(message + "\n") }
func showText(path string)        { exec.Command("cat", path).Run() }
func shiftHeld() bool             { return false }
func claim(string) (func(), bool) { return func() {}, true }
func findGame() handle            { return 0 }
func windowTitle(handle) string   { return "" }
func windowOpen(handle) bool      { return false }
func closeWindow(handle)          {}
func focusWindow(handle)          {}
func cursorMonitor() monitor      { return monitor{} }
func newCover(monitor) *cover     { return &cover{} }
func (c *cover) fade()            {}
func profileProcesses(string) int { return 0 }
