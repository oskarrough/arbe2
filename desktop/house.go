package main

import (
	"bytes"
	"cmp"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
	"github.com/egoist/mygo/plugins/updater"
)

// The house is the arbe server and its runner on this machine. When the
// window's server doesn't answer and it lives here (localhost), the app can
// start it. It outlives the window so agents finish their work. On Windows
// a new house runs directly; an existing WSL house stays there.

//go:embed house.sh
var houseScript string

type house struct {
	// Start is whether the app starts the house when nothing answers.
	Start *bool `json:"start,omitempty"`
	// A previous app ran its own houses in WSL. A listener we only opened
	// is neither a WSL nor a native installation managed by this app.
	Windows string `json:"windows,omitempty"`
	// Dir is the folder it starts in, the runner's folder; "~" by default.
	Dir string `json:"dir,omitempty"`
	// Command starts it, as you would in a terminal there, like "arbe server run".
	// "arbe", the default, is the arbe checkout in Dir or the app's own copy,
	// by path; bin.js starts the server when house.sh sets ARBE_DESKTOP_HOUSE.
	Command string `json:"command,omitempty"`
}

func (h house) starts() bool {
	if h.Start != nil {
		return *h.Start
	}
	return h.Windows != "manual"
}

func (h house) dir() string     { return cmp.Or(h.Dir, "~") }
func (h house) command() string { return cmp.Or(h.Command, "arbe") }

// The house's settings have a file of their own, house.json beside
// settings.json, so an older app that rewrites settings.json keeps them.
func loadHouse() (saved house) {
	readAppJSON("house.json", &saved)
	return saved
}

func saveHouse(h house) error {
	if runtime.GOOS == "windows" && h.Windows == "" {
		h.Windows = "manual"
		if useWSL {
			h.Windows = "wsl"
		}
	}
	data, _ := json.MarshalIndent(h, "", "\t")
	file, err := os.CreateTemp(appFile("."), "house-*.json")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(data)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(file.Name(), appFile("house.json"))
}

// Opening a listener or following an invite is not installing a house. Mark it
// before the saved URL or appVersion can look like a prior WSL installation.
func rememberManual(address string) error {
	if runtime.GOOS != "windows" || useWSL || !local(address) {
		return nil
	}
	h := loadHouse()
	if h.Windows != "" {
		return nil
	}
	h.Windows = "manual"
	if err := saveHouse(h); err != nil {
		return err
	}
	setHouse(func(state *HouseState) { state.StartsWhenDown = h.starts() })
	if startWhenDownItem != nil {
		startWhenDownItem.SetChecked(h.starts())
	}
	return nil
}

// local is whether the server's address is this machine, the only house the
// app can start.
func local(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	switch u.Hostname() {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}

// port is the window's server's port, the one the house starts arbe on.
func port(origin string) string {
	u, err := url.Parse(origin)
	if err != nil {
		return ""
	}
	if p := u.Port(); p != "" {
		return p
	}
	return map[string]string{"http": "80", "https": "443"}[u.Scheme]
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// Only stage takes an argument: the version of the app about to be installed.
func runHouse(action string, h house, timeout time.Duration, next ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if runtime.GOOS == "windows" && !useWSL {
		return windowsHouse(ctx, action, h, next...)
	}
	var vars []string
	if len(next) != 0 {
		vars = append(vars, "HOUSE_NEXT="+shellQuote(next[0]))
	}
	dir := h.dir()
	if dir == "~" || strings.HasPrefix(dir, "~/") {
		dir = `"$HOME"` + shellQuote(strings.TrimPrefix(dir, "~"))
	} else {
		dir = shellQuote(dir)
	}
	app := ""
	if installCommandRelease == "1" {
		app, _ = os.Executable()
	}
	script := "HOUSE_DIR=" + dir + "\nHOUSE_COMMAND=" + shellQuote(h.command()) + "\nHOUSE_PORT=" + shellQuote(port(origin)) +
		"\nHOUSE_SHELL=" + shellQuote(mygo.App.Version()) + "\nHOUSE_APP=" + shellQuote(app) +
		"\nHOUSE_SCRIPT=" + shellQuote(houseScript) + "\n" + strings.Join(append(vars, houseScript), "\n")
	login := `exec "${SHELL:-sh}" -lc "exec sh -s ` + action + `"`
	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = wslCommand(ctx, "--cd", "~", "-e", "sh", "-c", login)
	} else {
		cmd = exec.CommandContext(ctx, "sh", "-c", login)
	}
	cmd.Stdin = strings.NewReader(script)
	var out, problem bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &problem
	err := cmd.Run()
	text := strings.TrimSpace(decodeWSL(out.Bytes()))
	if err != nil {
		msg := strings.TrimSpace(decodeWSL(problem.Bytes()) + "\n" + text)
		// Windows ends a process that ran out of time with exit status 1,
		// which on its own says nothing
		if ctx.Err() != nil {
			if msg == "" {
				return text, errSlow
			}
			return text, fmt.Errorf("%w\n%s", errSlow, msg)
		}
		if msg != "" {
			return text, errors.New(msg)
		}
		return text, err
	}
	return text, nil
}

var errSlow = errors.New("It gave no answer in time.")

// ports.json can be stale or shared with a different store in the same folder.
// Trust only the live lock holder and a local port that answers as arbe.
func openRunningHouse(h house, expectedPID string) bool {
	out, err := runHouse("serving", h, 5*time.Second)
	line := out[strings.LastIndex(out, "\n")+1:]
	holder, ports, ok := strings.Cut(strings.TrimPrefix(line, "serving "), " ")
	if expectedPID != "" && holder != expectedPID {
		return false
	}
	var listener struct{ PID, Port int }
	if err != nil || !ok || json.Unmarshal([]byte(ports), &listener) != nil ||
		listener.PID <= 0 || fmt.Sprint(listener.PID) != holder || listener.Port < 1 || listener.Port > 65535 {
		return false
	}
	address := fmt.Sprintf("http://127.0.0.1:%d", listener.Port)
	client := http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if identifyHouse(&client, address) != starting {
		boot.fail(fmt.Sprintf("The house is running on port %d, but Arbe can't reach it.", listener.Port), true)
		return true
	}
	// The window trusts just one origin. Relaunch as Join does, without taking
	// ownership of the running process or interrupting a switch in progress.
	if err := rememberManual(address); err != nil {
		boot.failDetails(bootFailure{Note: "Couldn't save the house settings.", Diagnostics: err.Error()}, true)
		return true
	}
	if address != origin && switching.CompareAndSwap(false, true) {
		_ = relaunchAt(address, "")
	}
	return true
}

func startupFailed(h house, err error) {
	said := err.Error()
	note := "The house stopped during startup. Open the house log for details."
	switch {
	case strings.Contains(said, " is served by process "):
		_, after, _ := strings.Cut(said, " is served by process ")
		pid, _, _ := strings.Cut(after, ";")
		if openRunningHouse(h, pid) {
			return
		}
		note = "Another house is using this store, but Arbe couldn't find its address."
	case errors.Is(err, errSlow):
		note = "The house took too long to start."
	case strings.Contains(said, "No folder "):
		note = "The house's folder, " + h.dir() + ", isn't there. Create it, or change dir in house.json."
	case strings.Contains(said, "EADDRINUSE"):
		note = "Another service is using a port the house needs."
	case strings.Contains(said, "ENOSPC"):
		note = "There's no space left on the drive."
	case strings.Contains(said, "EACCES") || strings.Contains(said, "Permission denied"):
		note = "Arbe doesn't have permission to open a file or folder it needs."
	case strings.Contains(said, ": not found") || strings.Contains(said, "command not found"):
		note = "The command " + h.command() + " wasn't found. Check that it runs in a terminal."
	default:
		for _, line := range strings.Split(said, "\n") {
			for _, prefix := range []string{"House release ", "Signature check failed", "Couldn't find the latest", "Couldn't reach ", "No Node download", "The house is running on port ", "Error: "} {
				if strings.HasPrefix(line, prefix) {
					note = strings.TrimPrefix(line, "Error: ")
				}
			}
		}
	}
	boot.failDetails(bootFailure{Note: note, Diagnostics: said}, true)
}

// logPath is the log house.sh named, as a path this machine opens: on
// Windows, the WSL file through \\wsl.localhost.
func logPath(out string) string {
	first, _, _ := strings.Cut(out, "\n")
	distro, file, ok := strings.Cut(first, ":")
	if !ok || file == "" {
		return ""
	}
	if runtime.GOOS == "windows" && distro != "" {
		return `\\wsl.localhost\` + distro + strings.ReplaceAll(file, "/", `\`)
	}
	return file
}

// houseMu keeps starts one at a time, and lets leaveHouse wait out one under
// way before it stops what it started.
var houseMu sync.Mutex

// Under houseMu. Even a failed start may have launched setup, so a retry
// that can't wake WSL must still check for it when switching houses.
var triedHouseStart, wslFailed bool

func startHouse(manual bool) {
	houseMu.Lock()
	defer houseMu.Unlock()
	h := loadHouse()
	if stoppedByHand.Load() || (!manual && !h.starts()) {
		return
	}
	if useWSL {
		boot.set("Waking WSL")
		failure := wakeWSL()
		wslFailed = failure != nil
		if failure != nil {
			failure.WSL = true
			boot.failDetails(*failure, true)
			return
		}
		boot.set("Connecting to the house")
	}
	// The port can change hands even while WSL wakes. HTTP silence isn't an empty port.
	if !local(origin) || listening() {
		return
	}
	if h.command() == "arbe" && openRunningHouse(h, "") {
		return
	}
	if runtime.GOOS == "windows" && h.Windows != "native" && !useWSL {
		if h.Windows == "manual" && h.Start == nil {
			h.Start = new(bool)
		}
		h.Windows = "native"
		if err := saveHouse(h); err != nil {
			startupFailed(h, err)
			return
		}
	}
	triedHouseStart = true
	out, err := runHouse("start", h, 30*time.Second)
	if err != nil {
		startupFailed(h, err)
		return
	}
	boot.Lock()
	if _, pos, ok := strings.Cut(out, "\nlog-from "); ok {
		boot.log = attemptLog{path: logPath(out), began: time.Now()}
		fmt.Sscan(pos, &boot.log.from)
		boot.installing = strings.HasSuffix(out, "installing")
	}
	boot.manualStart = false
	boot.starting, boot.failed, boot.stopped = true, false, false
	boot.Unlock()
	boot.tell()
}

// leaveHouse stops the house's first-time setup, for a switch to another
// server; a house that has arbe set up keeps running. Once it has, it holds
// houseMu until the app relaunches, so no start slips in after it.
func leaveHouse() error {
	stopWaking()
	houseMu.Lock()
	if !local(origin) {
		return nil
	}
	if runtime.GOOS == "windows" && !triedHouseStart {
		boot.Lock()
		choosing := boot.choosing
		boot.Unlock()
		if !useWSL || choosing || wslFailed {
			return nil
		}
	}
	if _, err := runHouse("cancel-setup", loadHouse(), 20*time.Second); err != nil {
		resumeWaking()
		houseMu.Unlock()
		return fmt.Errorf("couldn't stop house setup: %w", err)
	}
	return nil
}

// boot is how far the window is from showing arbe, for the starting page: the
// step it's on, and once something went wrong, the error page's note.
var boot bootState

type bootState struct {
	sync.Mutex
	step        string
	log         attemptLog
	manualStart bool // deliberately waiting for Start, even if the preference changes
	installing  bool // the house is fetching arbe the first time
	starting    bool // this app started the house and waits for it
	failed      bool
	stopped     bool // local startup stopped and won't auto-retry until Try again
	failure     bootFailure
	choosing    bool // a first launch asks whether to start a house here or join one
}

func (b *bootState) set(step string) {
	b.Lock()
	changed := b.step != step
	b.step = step
	b.Unlock()
	if changed {
		b.tell()
	}
}

func (b *bootState) waitForStart() {
	b.Lock()
	changed := !b.manualStart
	b.manualStart = true
	b.failed, b.stopped = false, false
	b.Unlock()
	if changed {
		b.tell()
	}
}

// fail turns the starting page into the error page.
func (b *bootState) fail(note string, stopped bool) {
	b.failDetails(bootFailure{Note: note}, stopped)
}

type bootFailure struct {
	Note        string `json:"note"`
	Diagnostics string `json:"diagnostics,omitempty"`
	WSL         bool   `json:"wsl,omitempty"`
	Command     string `json:"command,omitempty"`
	After       string `json:"after,omitempty"`
}

func (b *bootState) failDetails(failure bootFailure, stopped bool) {
	b.Lock()
	b.manualStart = false
	b.failed, b.stopped, b.failure = true, stopped, failure
	b.Unlock()
	b.tell()
}

// retry switches the page back into Starting arbe immediately on click.
func (b *bootState) retry() {
	b.Lock()
	b.manualStart = false
	b.failed, b.stopped, b.step = false, false, "Connecting to the house"
	b.Unlock()
	b.tell()
}

func (b *bootState) isStopped() bool {
	b.Lock()
	defer b.Unlock()
	return b.stopped
}

// bootChanged tells the starting page at once, between its own asks.
var bootChanged = mygo.NewEvent[Boot]("boot")

func (b *bootState) tell() {
	if win != nil {
		_ = bootChanged.Emit(win, Desktop{}.Boot())
	}
}

// RememberHouseVersion keeps the last version this address reported, never a guess from disk.
func (Desktop) RememberHouseVersion(version string) error {
	key := "houseVersion:" + origin
	var last string
	if version == "" || (preferences.Get(key, &last) && version == last) {
		return nil
	}
	return preferences.Set(key, version)
}

// Boot is what the starting page shows, asked twice a second: a step under
// "Starting arbe", or, once Failed, the error page with its note.
type Boot struct {
	bootFailure
	Server           string `json:"server"`
	Step             string `json:"step"`
	Detail           string `json:"detail"`
	Failed           bool   `json:"failed"`
	Stopped          bool   `json:"stopped"`
	Choosing         bool   `json:"choosing"`
	App              string `json:"app"`
	Platform         string `json:"platform"`
	LastHouseVersion string `json:"lastHouseVersion,omitempty"`
	ShellUpdate      string `json:"shellUpdate,omitempty"`
	ManualStart      bool   `json:"manualStart,omitempty"`
	StartsWhenDown   bool   `json:"startsWhenDown"`
}

func (Desktop) Boot() Boot {
	boot.Lock()
	defer boot.Unlock()
	state := Boot{
		Server:   origin,
		App:      mygo.App.Version(),
		Platform: runtime.GOOS + "/" + runtime.GOARCH,
	}
	if useWSL && local(origin) {
		state.Platform += " (app) · Linux via WSL (house)"
	}
	if boot.choosing {
		state.Choosing = true
		return state
	}
	if boot.failed || boot.manualStart {
		state.Failed = true
		state.Stopped = boot.stopped
		if !boot.manualStart {
			state.bootFailure = boot.failure
		}
		state.ManualStart = boot.manualStart
		state.StartsWhenDown = houseState().StartsWhenDown
		preferences.Get("houseVersion:"+origin, &state.LastHouseVersion)
		state.ShellUpdate = updater.AvailableVersion()
		return state
	}
	if boot.installing {
		state.Step = "Setting up the house for the first time"
		// Keep the last setup step on screen while the installers write diagnostics.
		for _, line := range boot.log.lines() {
			line = strings.TrimSpace(line)
			switch {
			case line == "Downloading node", strings.HasPrefix(line, "Fetching node-v"):
				state.Detail = "Downloading Node"
			case line == "Downloading Git":
				state.Detail = "Downloading Git"
			case strings.HasPrefix(line, "Downloading house release "):
				state.Detail = "Downloading the house"
			case line == "Installing house packages":
				state.Detail = line
			case strings.HasPrefix(line, "staged v"):
				state.Detail = "Starting the house"
			}
		}
		return state
	}
	state.Step = boot.step
	return state
}

// The first byte this start wrote to the log, after any rotation. A house
// already running (or not started at all) has no attempt log.
type attemptLog struct {
	began time.Time
	path  string
	from  int64
}

func (attempt attemptLog) lines() []string {
	if attempt.from < 1 {
		return nil
	}
	file, err := os.Open(attempt.path)
	if err != nil {
		return nil
	}
	defer file.Close()
	if _, err := file.Seek(attempt.from-1, io.SeekStart); err != nil {
		return nil
	}
	data, err := io.ReadAll(file)
	if err != nil {
		return nil
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func (attempt attemptLog) tail(n int) string {
	lines := attempt.lines()
	return strings.Join(lines[max(0, len(lines)-n):], "\n")
}

func (b *bootState) failWithLog(note string) {
	b.Lock()
	log := b.log
	b.Unlock()
	b.failDetails(bootFailure{Note: note, Diagnostics: log.tail(10)}, false)
}

// houseStopped turns the starting page into the error page when the house it
// waits for stops, with the reason; Try again starts it again.
func houseStopped() bool {
	boot.Lock()
	starting := boot.starting
	boot.Unlock()
	if !starting {
		return false
	}
	out, err := runHouse("status", loadHouse(), 20*time.Second)
	if err != nil || !strings.HasSuffix(out, "stopped") {
		return false
	}
	boot.Lock()
	log := boot.log
	boot.starting, boot.installing = false, false
	boot.Unlock()
	startupFailed(loadHouse(), errors.New(log.tail(15)))
	return true
}

// checkAppVersion reads the house's last result without looking for releases itself.
func checkAppVersion() {
	h := loadHouse()
	if !h.starts() || !local(origin) {
		return
	}
	out, _ := runHouse("needs-shell", h, 30*time.Second)
	last := out[strings.LastIndex(out, "\n")+1:]
	if fields := strings.Fields(last); len(fields) == 3 && fields[0] == "needs-shell" && fields[1] != toldTooOld {
		toldTooOld = fields[1]
		tooOld(fields[1], fields[2])
	}
}

// toldTooOld is the release tooOld last told you about.
var toldTooOld string

// tooOld tells you a release of arbe needs a newer Arbe app, and offers
// the app's own update; until then the house keeps the release it has.
func tooOld(release, need string) {
	mygo.RunOnMain(func() {
		res, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent:  win,
			Title:   "Arbe",
			Message: "Update the app for house release " + release,
			Detail: fmt.Sprintf("This release needs Arbe %s or newer. You have %s.",
				need, mygo.App.Version()),
			Buttons:       []string{"Update Arbe", "Later"},
			DefaultButton: 0,
			CancelButton:  1,
		})
		if err == nil && res.Button == 0 {
			updater.CheckForUpdates()
		}
	})
}

// Login opens pi in a terminal on this machine, to log in to a model with
// /login; the page offers it when the house's runner has none.
func (Desktop) Login() error {
	_, err := runHouse("login", loadHouse(), 30*time.Second)
	return err
}

// ownerKey lets the window in as the owner of a house on this machine, as
// the CLI comes in: the owner key from beside the store goes into the cookie
// the server reads, HTTPOnly so no script on the page sees it, and only until
// the app quits.
// houseKey is the owner key, which the app also uses to ask whether arbe has
// the threads list ready
var houseKey string

func ownerKey() {
	u, err := url.Parse(origin)
	if err != nil || !local(origin) {
		return
	}
	out, err := runHouse("key", loadHouse(), 20*time.Second)
	key := out[strings.LastIndex(out, "\n")+1:]
	if err != nil || !strings.HasPrefix(key, "aok_") {
		return
	}
	houseKey = key
	_ = mygo.Cookies.Set(mygo.Cookie{
		Name:     "arbe_key_" + port(origin),
		Value:    key,
		Domain:   u.Hostname(),
		Secure:   u.Scheme == "https",
		HTTPOnly: true,
		SameSite: mygo.CookieSameSiteStrict,
	})
}

// houseMenu is the switch, Join another house and the log, which Settings'
// House and Cmd-K hold too. Ticking the switch while nothing
// answers starts the house at once; to update, the page restarts it. On macOS
// it sits among the usual menus, since Edit is what makes Cmd+A, C and V work.
func houseMenu() *mygo.Menu {
	house := houseItem()
	if runtime.GOOS != "darwin" {
		return mygo.NewMenu([]*mygo.MenuItem{house})
	}
	return mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu},
		{Role: mygo.RoleFileMenu},
		{Role: mygo.RoleEditMenu},
		{Role: mygo.RoleViewMenu},
		house,
		{Role: mygo.RoleWindowMenu},
	})
}

// startWhenDownItem is the House menu's checkbox, kept in step when
// Settings or Cmd-K flips the same setting.
var startWhenDownItem *mygo.MenuItem

func houseItem() *mygo.MenuItem {
	startWhenDownItem = &mygo.MenuItem{
		Label:   "Start the house automatically",
		Type:    mygo.MenuItemCheckbox,
		Checked: loadHouse().starts(),
		Click:   func(item *mygo.MenuItem, _ *mygo.Window) { setStartWhenDown(item.IsChecked()) },
	}
	return &mygo.MenuItem{Label: "House", Submenu: []*mygo.MenuItem{
		startWhenDownItem,
		{Label: "Join another house…", Click: func(*mygo.MenuItem, *mygo.Window) { openSwitchServer() }},
		{Label: "Open house log", Click: func(*mygo.MenuItem, *mygo.Window) { openHouseLog() }},
	}}
}

// setStartWhenDown turns starting the house when nothing answers on or off;
// turned on while nothing answers, it starts it at once.
func setStartWhenDown(on bool) {
	Desktop{}.SetStartOnNextLaunch(on)
	if on && local(origin) {
		go startHouse(false)
	}
}

// SetStartOnNextLaunch saves the preference without starting the house this time.
func (Desktop) SetStartOnNextLaunch(on bool) {
	h := loadHouse()
	h.Start = &on
	saveHouse(h)
	if startWhenDownItem != nil {
		startWhenDownItem.SetChecked(on)
	}
	setHouse(func(s *HouseState) { s.StartsWhenDown = on })
}

func openHouseLog() {
	go func() {
		out, _ := runHouse("status", loadHouse(), 20*time.Second)
		if path := logPath(out); path != "" {
			mygo.Shell.OpenPath(path)
		}
	}()
}
