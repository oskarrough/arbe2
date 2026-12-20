package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/egoist/mygo/plugins/preferences"
)

// Decide once, before a flag or Start my own can change the evidence. Previous
// Windows versions only ran local houses in WSL. appVersion survives a switch
// to a remote address and was only saved after a local house answered.
var useWSL bool

func windowsUsesWSL() bool {
	if runtime.GOOS != "windows" {
		return false
	}
	if h := loadHouse(); h.Windows != "" {
		return h.Windows != "native" && h.Windows != "manual"
	}
	var last string
	_, err := os.Stat(appFile("house.json"))
	return !os.IsNotExist(err) || local(loadSettings().URL) || preferences.Get("appVersion", &last)
}

// A cold WSL takes a while to boot, so
// startHouse wakes it first with a wait of its own, and says in plain words
// when it can't: not installed, no Linux in it yet, a feature it needs off.

const waking = 2 * time.Minute

// wslCommand is wsl.exe with no console window, telling its own messages in
// UTF-8 rather than UTF-16. Cancelling it ends the whole tree, and Run gives
// up on output pipes a stray child still holds soon after.
func wslCommand(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "wsl.exe", args...)
	cmd.Env = append(os.Environ(), "WSL_UTF8=1")
	cmd.WaitDelay = 5 * time.Second
	hideWindow(cmd)
	killTree(cmd)
	return cmd
}

// wake is the wake in flight, which quitting, or switching servers, cancels
// and waits out.
var wake struct {
	sync.Mutex
	cancel context.CancelFunc
	done   chan struct{}
	quit   bool
}

// stopWaking stops the wake in flight and any after it.
func stopWaking() {
	wake.Lock()
	cancel, done := wake.cancel, wake.done
	wake.quit = true
	wake.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

func resumeWaking() {
	wake.Lock()
	wake.quit = false
	wake.Unlock()
}

func wakeWSL() *bootFailure {
	if _, err := exec.LookPath("wsl.exe"); err != nil {
		return enableWSL("WSL isn’t installed.")
	}
	ctx, cancel := context.WithTimeout(context.Background(), waking)
	done := make(chan struct{})
	wake.Lock()
	if wake.quit {
		wake.Unlock()
		cancel()
		return &bootFailure{Note: "Stopped waking WSL."}
	}
	wake.cancel, wake.done = cancel, done
	wake.Unlock()
	defer func() {
		wake.Lock()
		wake.cancel, wake.done = nil, nil
		wake.Unlock()
		cancel()
		close(done)
	}()
	out, err := wslCommand(ctx, "-e", "sh", "-c", ":").CombinedOutput()
	if err == nil {
		return nil
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return &bootFailure{Note: "Stopped waking WSL."}
	}
	if ctx.Err() != nil {
		return &bootFailure{Note: "WSL didn’t start within " + waking.String() + ". Open your WSL terminal from the Start menu to see why, then try again."}
	}
	return explainWSL(decodeWSL(out), err)
}

func enableWSL(reason string) *bootFailure {
	return &bootFailure{
		Note:    reason + " Open PowerShell as administrator and run:",
		Command: "wsl --install --no-distribution",
		After:   "Restart Windows, then try again.",
	}
}

// WSL's error codes work in every language; the English phrases catch older versions.
func explainWSL(said string, err error) *bootFailure {
	message := strings.ToLower(said)
	has := func(words ...string) bool {
		for _, word := range words {
			if strings.Contains(message, strings.ToLower(word)) {
				return true
			}
		}
		return false
	}
	switch {
	case has("WSL_E_DEFAULT_DISTRO_NOT_FOUND", "WSL_E_DISTRO_NOT_FOUND", "no installed distributions"):
		return &bootFailure{
			Note:    "WSL has no Linux distribution. In PowerShell, run:",
			Command: "wsl --install -d Ubuntu",
			After:   "Choose an Ubuntu username and password when prompted, then click Try again here.",
		}
	case has("WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED", "0x8007019e", "Subsystem for Linux is not installed", "Subsystem for Linux has not been enabled"):
		return enableWSL("WSL isn’t enabled.")
	case has("WSL_E_VIRTUAL_MACHINE_PLATFORM_REQUIRED"):
		return enableWSL("Virtual Machine Platform is off.")
	case has("0x80370102", "HCS_E_HYPERV_NOT_INSTALLED"):
		return &bootFailure{Note: "WSL can’t start. In Task Manager → Performance → CPU, check that virtualization is enabled. If not, enable it in your PC’s firmware settings. Turn on Virtual Machine Platform in Windows Features, restart Windows, then try again."}
	}
	detail := strings.TrimSpace(said)
	if detail == "" {
		detail = err.Error()
	}
	return &bootFailure{Note: "WSL didn’t start. Open your WSL terminal from the Start menu to see why, then try again.", Diagnostics: detail}
}

// decodeWSL reads wsl.exe's output, which older versions write in UTF-16
// whatever WSL_UTF8 says; Linux's own output comes through as UTF-8.
func decodeWSL(b []byte) string {
	if len(b) >= 2 && len(b)%2 == 0 && (bytes.HasPrefix(b, []byte{0xff, 0xfe}) || looksUTF16(b)) {
		b = bytes.TrimPrefix(b, []byte{0xff, 0xfe})
		units := make([]uint16, len(b)/2)
		for i := range units {
			units[i] = uint16(b[2*i]) | uint16(b[2*i+1])<<8
		}
		return string(utf16.Decode(units))
	}
	return string(b)
}

// looksUTF16 is whether most odd bytes are zero, as ASCII in UTF-16LE is.
func looksUTF16(b []byte) bool {
	zeros := 0
	for i := 1; i < len(b); i += 2 {
		if b[i] == 0 {
			zeros++
		}
	}
	return zeros*2 > len(b)/2
}
