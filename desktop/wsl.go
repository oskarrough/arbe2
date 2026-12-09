package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

// On Windows the house lives in WSL. A cold WSL takes a while to boot, so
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

// stopWaking stops the wake in flight and any after it; true when there was
// one.
func stopWaking() bool {
	wake.Lock()
	cancel, done := wake.cancel, wake.done
	wake.quit = true
	wake.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
	return cancel != nil
}

func resumeWaking() {
	wake.Lock()
	wake.quit = false
	wake.Unlock()
}

func wakeWSL() error {
	if _, err := exec.LookPath("wsl.exe"); err != nil {
		return errors.New(wslNotInstalled)
	}
	ctx, cancel := context.WithTimeout(context.Background(), waking)
	done := make(chan struct{})
	wake.Lock()
	if wake.quit {
		wake.Unlock()
		cancel()
		return errors.New("Stopped waking WSL.")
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
		return errors.New("Stopped waking WSL.")
	}
	if ctx.Err() != nil {
		return errors.New("WSL didn't start within " + waking.String() + ". Open Ubuntu (or your WSL terminal) from the Start menu to see why; then try again once WSL starts.")
	}
	return errors.New(explainWSL(decodeWSL(out), err))
}

const wslNotInstalled = "The house needs WSL. In PowerShell as administrator, run: wsl --install --no-distribution\nRestart Windows, then try again."

// WSL's error codes work in every language; the English phrases catch older versions.
func explainWSL(said string, err error) string {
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
		return "WSL has no Linux distribution. In PowerShell, run: wsl --install -d Ubuntu\nCreate your Ubuntu user, then try again."
	case has("WSL_E_WSL_OPTIONAL_COMPONENT_REQUIRED", "0x8007019e", "Subsystem for Linux is not installed", "Subsystem for Linux has not been enabled"):
		return wslNotInstalled
	case has("WSL_E_VIRTUAL_MACHINE_PLATFORM_REQUIRED"):
		return "Virtual Machine Platform is off. In PowerShell as administrator, run: wsl --install --no-distribution\nRestart Windows, then try again."
	case has("0x80370102", "HCS_E_HYPERV_NOT_INSTALLED"):
		return "WSL can't start: a Windows feature it needs isn't available. Check that Task Manager, Performance, CPU says Virtualization: Enabled (if not, turn it on in your PC's firmware settings), and that Virtual Machine Platform is on in Windows Features. Restart Windows, then try again."
	}
	detail := strings.TrimSpace(said)
	if detail == "" {
		detail = err.Error()
	}
	return "WSL didn't start. Open Ubuntu (or your WSL terminal) from the Start menu; then try again once WSL starts.\n\n" + detail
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
