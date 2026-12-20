package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
	"golang.org/x/sys/windows"
)

//go:embed windows-release.js
var windowsRelease []byte

type windowsPaths struct {
	dir, store, state, own, node, git, release string
}

func pathsFor(h house) (windowsPaths, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return windowsPaths{}, err
	}
	dir := h.dir()
	if dir == "~" || strings.HasPrefix(dir, "~/") || strings.HasPrefix(dir, `~\`) {
		dir = filepath.Join(home, strings.TrimPrefix(dir, "~"))
	}
	data := cmp.Or(os.Getenv("XDG_DATA_HOME"), filepath.Join(home, ".local", "share"))
	own := filepath.Join(data, "arbe-desktop")
	state := filepath.Join(cmp.Or(os.Getenv("XDG_STATE_HOME"), filepath.Join(home, ".local", "state")), "arbe-desktop")
	store := cmp.Or(os.Getenv("DB_PATH"), filepath.Join(data, "arbe", "arbe.sqlite"))
	if !filepath.IsAbs(store) {
		store = filepath.Join(dir, store)
	}
	if name := os.Getenv("ARBE_HOUSE"); name != "" && name != "default" {
		if !filepath.IsLocal(name) || filepath.Base(name) != name || name == "." {
			return windowsPaths{}, errors.New("Invalid house name")
		}
		store = filepath.Join(data, "arbe", "houses", name, "arbe.sqlite")
	}
	return windowsPaths{
		dir: dir, store: store, state: state, own: own,
		node: filepath.Join(own, "node", "node.exe"), git: filepath.Join(own, "Git"), release: filepath.Join(own, "arbe"),
	}, nil
}

func checkoutIn(dir string) bool {
	manifest, err := os.ReadFile(filepath.Join(dir, "package.json"))
	var pkg struct{ Name string }
	return err == nil && json.Unmarshal(manifest, &pkg) == nil && pkg.Name == "arbe" && exists(filepath.Join(dir, "bin.js"))
}

func running(pid uint32) windows.Handle {
	process, err := windows.OpenProcess(windows.SYNCHRONIZE, false, pid)
	if err != nil {
		return 0
	}
	if result, _ := windows.WaitForSingleObject(process, 0); result == uint32(windows.WAIT_TIMEOUT) {
		return process
	}
	windows.CloseHandle(process)
	return 0
}

func stopName(token string) *uint16 {
	name, _ := windows.UTF16PtrFromString(`Local\arbe-stop-` + token)
	return name
}

// The event dies with the supervisor. A pid on its own can be reused by an
// unrelated program; we never signal one, or a house on another port.
func windowsHouse(ctx context.Context, action string, h house, next ...string) (string, error) {
	paths, err := pathsFor(h)
	if err != nil {
		return "", err
	}
	switch action {
	case "key", "serving":
		lock, err := os.ReadFile(paths.store + ".lock")
		if err != nil {
			return "", err
		}
		var pid uint32
		fmt.Sscan(string(lock), &pid)
		process := running(pid)
		if process == 0 {
			return "", nil
		}
		defer windows.CloseHandle(process)
		ports, err := os.ReadFile(filepath.Join(filepath.Dir(paths.store), "ports.json"))
		if action == "serving" {
			return fmt.Sprintf("serving %d %s", pid, ports), err
		}
		// Another localhost house (including WSL) must not receive this store's key.
		var owner struct{ PID, Port uint32 }
		if err != nil || json.Unmarshal(ports, &owner) != nil || pid != owner.PID || fmt.Sprint(owner.Port) != port(origin) {
			return "", nil
		}
		key, err := os.ReadFile(filepath.Join(filepath.Dir(paths.store), "owner.key"))
		return strings.TrimSpace(string(key)), err
	case "needs-shell", "stage":
		if h.command() != "arbe" || checkoutIn(paths.dir) || !exists(filepath.Join(paths.release, ".release")) {
			return "", nil
		}
		cmd := exec.CommandContext(ctx, paths.node, filepath.Join(paths.release, "desktop", "windows-release.js"), action)
		hideWindow(cmd)
		killTree(cmd)
		cmd.Env = append(os.Environ(), "HOUSE_SHELL="+mygo.App.Version())
		if len(next) > 0 {
			cmd.Env = append(cmd.Env, "HOUSE_NEXT="+next[0])
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			return "", fmt.Errorf("%w: %s", err, out)
		}
		return strings.TrimSpace(string(out)), nil
	case "login":
		return "", errors.New("Connect your AI account in the model picker")
	}

	log := filepath.Join(paths.state, "house.log")
	prefix := ":" + log + "\n"
	pidFile := filepath.Join(paths.state, "house.pid")
	setup := filepath.Join(paths.state, "house.setup")
	pidLine, _ := os.ReadFile(pidFile)
	var pid uint32
	var token, startedPort string
	fmt.Sscan(string(pidLine), &pid, &token, &startedPort)
	address := port(origin)
	if process := running(pid); process != 0 {
		defer windows.CloseHandle(process)
		if stop, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, stopName(token)); err == nil {
			defer windows.CloseHandle(stop)
			if action == "cancel-setup" {
				settingUp, _ := os.ReadFile(setup)
				if string(settingUp) != token {
					return "", nil
				}
			} else if startedPort != address {
				if action == "status" {
					return prefix + "elsewhere", nil
				}
				return "", fmt.Errorf("The house is running on port %s. Connect to that port or stop the house first.", startedPort)
			}
			if action != "stop" && action != "cancel-setup" {
				return prefix + "running", nil
			}
			if err := windows.SetEvent(stop); err != nil {
				return "", err
			}
			if result, _ := windows.WaitForSingleObject(process, 12_000); result != windows.WAIT_OBJECT_0 {
				return "", errSlow
			}
		}
	}
	if action != "start" {
		return prefix + "stopped", nil
	}
	if info, err := os.Stat(paths.dir); err != nil || !info.IsDir() {
		return "", fmt.Errorf("No folder %s", paths.dir)
	}
	for _, dir := range []string{paths.own, paths.state} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return "", err
		}
	}
	app, err := os.Executable()
	if err != nil {
		return "", err
	}
	// The house outlives the app. A running Windows executable is locked, so
	// use a private copy rather than preventing updates of the installed app.
	program := filepath.Join(paths.own, "house.exe")
	content, err := os.ReadFile(app)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(program, content, 0700); err != nil {
		return "", err
	}
	if installCommandRelease != "1" {
		app = ""
	}
	info := mygo.App.Version() + "\n" + app + "\n"
	if err := os.WriteFile(filepath.Join(paths.state, "app-info"), []byte(info), 0600); err != nil {
		return "", err
	}
	if stat, err := os.Stat(log); err == nil && stat.Size() > 5_000_000 {
		_ = os.Rename(log, log+".1")
	}
	output, err := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	defer output.Close()
	stat, err := output.Stat()
	if err != nil {
		return "", err
	}
	token = rand.Text()
	attributes := windows.SecurityAttributes{InheritHandle: 1}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	stop, err := windows.CreateEvent(&attributes, 1, 0, stopName(token))
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(stop)
	cmd := exec.Command(program, "--run-house")
	hideWindow(cmd)
	cmd.SysProcAttr.AdditionalInheritedHandles = []syscall.Handle{syscall.Handle(stop)}
	cmd.Dir, cmd.Stdout, cmd.Stderr = paths.dir, output, output
	cmd.Env = append(os.Environ(), "ARBE_DESKTOP_HOUSE="+token, "PORT="+address, "HOUSE_COMMAND="+h.command(), "HOUSE_SHELL="+mygo.App.Version())
	phase := "started"
	if !exists(filepath.Join(paths.release, "bin.js")) {
		phase = "installing"
		if err := os.WriteFile(setup, []byte(token), 0600); err != nil {
			return "", err
		}
	}
	if err := cmd.Start(); err != nil {
		return "", err
	}
	defer cmd.Process.Release()
	if err := os.WriteFile(pidFile, []byte(fmt.Sprintf("%d %s %s", cmd.Process.Pid, token, address)), 0600); err != nil {
		_ = windows.SetEvent(stop)
		return "", err
	}
	return fmt.Sprintf("%slog-from %d\n%s", prefix, stat.Size()+1, phase), nil
}

func exists(file string) bool { _, err := os.Stat(file); return err == nil }

type downloadProgress struct{ stall *time.Timer }

func (progress downloadProgress) Write(data []byte) (int, error) {
	progress.stall.Reset(30 * time.Second)
	return len(data), nil
}

// The desktop release pins both inputs. Never run or unpack an unverified download.
func (paths windowsPaths) provision(ctx context.Context) error {
	client := http.Client{Timeout: installing, Transport: netproxy.Transport()}
	for _, tool := range []struct{ folder, url, sha string }{
		{"node", "https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip", "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"},
		{"Git", "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/PortableGit-2.56.1.2-64-bit.7z.exe", "61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391"},
	} {
		dest := filepath.Join(paths.own, tool.folder)
		if exists(dest) {
			continue
		}
		fmt.Println("Downloading", tool.folder)
		staging := dest + ".staging"
		if err := os.RemoveAll(staging); err != nil {
			return err
		}
		if err := os.MkdirAll(staging, 0700); err != nil {
			return err
		}
		defer os.RemoveAll(staging)
		archive := filepath.Join(staging, filepath.Base(tool.url))
		download, cancel := context.WithCancel(ctx)
		defer cancel()
		stall := time.AfterFunc(30*time.Second, cancel)
		defer stall.Stop()
		req, err := http.NewRequestWithContext(download, "GET", tool.url, nil)
		if err != nil {
			return err
		}
		res, err := client.Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return fmt.Errorf("Couldn't reach %s: %s", tool.url, res.Status)
		}
		file, err := os.Create(archive)
		if err != nil {
			return err
		}
		hash := sha256.New()
		_, err = io.Copy(io.MultiWriter(file, hash, downloadProgress{stall}), io.LimitReader(res.Body, 128<<20))
		stall.Stop()
		if closeErr := file.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			return err
		}
		if fmt.Sprintf("%x", hash.Sum(nil)) != tool.sha {
			return fmt.Errorf("%s doesn't match its checksum", tool.folder)
		}
		// This PortableGit extracts to PortableGit beside itself and runs its own post-install.
		unpacked, executable := filepath.Join(staging, "PortableGit"), `bin\bash.exe`
		cmd := exec.CommandContext(ctx, archive, "-y", "-gm2")
		if tool.folder == "node" {
			unpacked, executable = strings.TrimSuffix(archive, ".zip"), "node.exe"
			cmd = exec.CommandContext(ctx, filepath.Join(os.Getenv("SystemRoot"), "System32", "tar.exe"), "-xf", archive)
		}
		hideWindow(cmd)
		cmd.Dir, cmd.Stdout, cmd.Stderr = staging, os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("extracting %s: %w", tool.folder, err)
		}
		if !exists(filepath.Join(unpacked, executable)) {
			return fmt.Errorf("Couldn't unpack %s", tool.folder)
		}
		if err := os.Rename(unpacked, dest); err != nil {
			return err
		}
	}
	return nil
}

// A job contains this process, the server, its runner and their children. Even
// if setup is cancelled or the supervisor crashes, no runner keeps reconnecting.
func runWindowsHouse() error {
	token := os.Getenv("ARBE_DESKTOP_HOUSE")
	stop, err := windows.OpenEvent(windows.SYNCHRONIZE, false, stopName(token))
	if token == "" || err != nil {
		return errors.New("No house to start")
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return err
	}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return err
	}
	// Leave the handle open until process exit, including through house restarts.
	if err := windows.AssignProcessToJobObject(job, windows.CurrentProcess()); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { windows.WaitForSingleObject(stop, windows.INFINITE); cancel() }()
	dir, err := os.Getwd()
	if err != nil {
		return err
	}
	paths, err := pathsFor(house{Dir: dir})
	if err != nil {
		return err
	}
	fmt.Printf("\n── %s: starting in %s\n", time.Now().Format(time.DateTime), dir)
	if err := paths.provision(ctx); err != nil {
		return err
	}
	bin := filepath.Join(paths.git, "bin")
	if err := os.Setenv("PATH", strings.Join([]string{filepath.Dir(paths.node), bin, os.Getenv("PATH")}, ";")); err != nil {
		return err
	}
	command := os.Getenv("HOUSE_COMMAND")
	own := command == "arbe" && !checkoutIn(dir)
	release := paths.release
	if !own {
		release = dir
	}
	if own && !exists(filepath.Join(release, "bin.js")) && !exists(release+".old") && !exists(filepath.Join(release+".next", ".release")) {
		// These are from the app, before we trust anything in the download.
		if err := os.WriteFile(filepath.Join(paths.own, "house.sh"), []byte(houseScript), 0600); err != nil {
			return err
		}
		script := filepath.Join(paths.own, "windows-release.mjs")
		if err := os.WriteFile(script, windowsRelease, 0600); err != nil {
			return err
		}
		cmd := exec.CommandContext(ctx, paths.node, script, "install")
		hideWindow(cmd)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			return err
		}
	}
	_ = os.Remove(filepath.Join(paths.state, "house.setup"))
	for ctx.Err() == nil {
		if own {
			if err := takeWindowsRelease(release); err != nil {
				return err
			}
		}
		cmd := exec.CommandContext(ctx, paths.node, filepath.Join(release, "bin.js"))
		if command != "arbe" {
			cmd = exec.CommandContext(ctx, filepath.Join(bin, "bash.exe"), "-c", command)
		}
		hideWindow(cmd)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		input, err := cmd.StdinPipe()
		if err != nil {
			return err
		}
		cmd.Cancel = func() error { _, err := io.WriteString(input, "stop\n"); return err }
		cmd.WaitDelay = 7 * time.Second
		err = cmd.Run()
		if ctx.Err() != nil {
			return nil
		}
		// settings.js requests a restart after closing the store and runner.
		if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == 75 {
			continue
		}
		if !own || !exists(filepath.Join(release+".old", "bin.js")) {
			return err
		}
		// The server removes .old once it listens. Until then a failure is a rollback.
		data, err := os.ReadFile(filepath.Join(release, ".release"))
		if err != nil {
			return err
		}
		var bad struct{ Tag string }
		if err := json.Unmarshal(data, &bad); err != nil {
			return err
		}
		fmt.Println("House release", bad.Tag, "stopped during startup. Restoring the previous release.")
		if err := os.WriteFile(release+".bad", []byte(bad.Tag), 0600); err != nil {
			return err
		}
		if err := os.RemoveAll(release); err != nil {
			return err
		}
		if err := os.Rename(release+".old", release); err != nil {
			return err
		}
	}
	return nil
}

func takeWindowsRelease(release string) error {
	old, next := release+".old", release+".next"
	if !exists(release) && exists(old) {
		if err := os.Rename(old, release); err != nil {
			return err
		}
	}
	if !exists(filepath.Join(next, ".release")) {
		return nil
	}
	if exists(release) {
		if err := os.RemoveAll(old); err != nil {
			return err
		}
		if err := os.Rename(release, old); err != nil {
			fmt.Println("Couldn't move the installed release:", err)
			return nil
		}
	}
	if err := os.Rename(next, release); err != nil {
		if exists(old) {
			fmt.Println("Couldn't take up the staged release:", err)
			return os.Rename(old, release)
		}
		return err
	}
	return nil
}
