package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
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
// start it: inside WSL on Windows, directly on Linux and macOS. It starts
// detached, so it outlives the window and agents finish their work. The page
// restarts it in place to update, so it keeps its process and house.sh's
// token.

//go:embed house.sh
var houseScript string

type house struct {
	// Start is whether the app starts the house when nothing answers; true by
	// default (nil means on).
	Start *bool `json:"start,omitempty"`
	// Dir is the folder it starts in, the runner's folder; "~" by default.
	Dir string `json:"dir,omitempty"`
	// Command starts it, as you would in a terminal there, like "arbe start".
	// "arbe", the default, is the arbe checkout in Dir or the app's own copy,
	// by path, started with `start` (house.sh).
	Command string `json:"command,omitempty"`
}

func (h house) starts() bool {
	return h.Start == nil || *h.Start
}

func (h house) dir() string {
	if h.Dir == "" {
		return "~"
	}
	return h.Dir
}

func (h house) command() string {
	if h.Command == "" {
		return "arbe"
	}
	return h.Command
}

// The house's settings have a file of their own, house.json beside
// settings.json, so an older app that rewrites settings.json keeps them.
func housePath() string {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "house.json")
}

func loadHouse() (h house) {
	if data, err := os.ReadFile(housePath()); err == nil {
		_ = json.Unmarshal(data, &h)
	}
	return h
}

func saveHouse(h house) {
	data, _ := json.MarshalIndent(h, "", "\t")
	_ = os.WriteFile(housePath(), data, 0o600)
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

// shellQuote quotes s for sh.
func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// runHouse runs house.sh with an action: start or status. It answers
// the script's output: the log's path, then the house's state.
func runHouse(ctx context.Context, action string, h house) (string, error) {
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
		"\nHOUSE_SCRIPT=" + shellQuote(houseScript) + "\n" + houseScript
	// The login shell's environment, as in a terminal: PATH with node and arbe
	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = wslCommand(ctx, "--cd", "~", "-e", "sh", "-c", `exec "${SHELL:-sh}" -lc "exec sh -s `+action+`"`)
	} else {
		cmd = exec.CommandContext(ctx, "sh", "-c", `exec "${SHELL:-sh}" -lc "exec sh -s `+action+`"`)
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

// whyNotStarted is the error page's note when house.sh start failed: what it
// said, under a line to act on when it's a failure we know.
func whyNotStarted(h house, err error) string {
	said := err.Error()
	first := ""
	switch {
	case errors.Is(err, errSlow):
		first = "The house took too long to start."
	case strings.Contains(said, "No folder "):
		first = "The house's folder, " + h.dir() + ", isn't there. Create it, or change dir in house.json."
	case strings.Contains(said, ": not found") || strings.Contains(said, "command not found"):
		first = "The command " + h.command() + " wasn't found in the login shell. Check that it runs in a terminal there."
	}
	if first == "" {
		return said
	}
	return first + "\n\n" + said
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

// startHouse starts the house unless it is set not to; true when it started
// one, or one this app started is already starting. Otherwise the starting
// page turns into the error page, saying why.
func startHouse(manual bool) bool {
	houseMu.Lock()
	defer houseMu.Unlock()
	h := loadHouse()
	if stoppedByHand.Load() || (!manual && !h.starts()) {
		return false
	}
	if runtime.GOOS == "windows" {
		boot.set("Waking WSL")
		if err := wakeWSL(); err != nil {
			boot.fail(err.Error(), true)
			return false
		}
		boot.set("Connecting to the house")
	}
	// The port can change hands even while WSL wakes. HTTP silence isn't an empty port.
	if !local(origin) || listening() {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := runHouse(ctx, "start", h)
	if err != nil {
		boot.fail(whyNotStarted(h, err), true)
		return false
	}
	boot.Lock()
	if _, pos, ok := strings.Cut(out, "\nlog-from "); ok {
		boot.log = attemptLog{path: logPath(out), began: time.Now()}
		fmt.Sscan(pos, &boot.log.from)
		boot.installing = strings.HasSuffix(out, "installing")
	}
	boot.manualStart = false
	boot.starting, boot.failed, boot.stopped, boot.note = true, false, false, ""
	boot.Unlock()
	boot.tell()
	return true
}

// leaveHouse stops the house's first-time setup, for a switch to another
// server; a house that has arbe set up keeps running. Once it has, it holds
// houseMu until the app relaunches, so no start slips in after it.
func leaveHouse() error {
	// A start still waking WSL stops there, before anything runs in it
	woke := stopWaking()
	houseMu.Lock()
	if woke || !local(origin) {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if _, err := runHouse(ctx, "cancel-setup", loadHouse()); err != nil {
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
	note        string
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
	b.failed, b.stopped, b.note = false, false, ""
	b.Unlock()
	if changed {
		b.tell()
	}
}

// fail turns the starting page into the error page.
func (b *bootState) fail(note string, stopped bool) {
	b.Lock()
	b.manualStart = false
	b.failed, b.stopped, b.note = true, stopped, note
	b.Unlock()
	b.tell()
}

// retry switches the page back into Starting arbe immediately on click.
func (b *bootState) retry() {
	b.Lock()
	b.manualStart = false
	b.failed, b.stopped, b.note, b.step = false, false, "", "Connecting to the house"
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
	Server           string `json:"server"`
	Step             string `json:"step"`
	Detail           string `json:"detail"`
	Failed           bool   `json:"failed"`
	Stopped          bool   `json:"stopped"`
	Note             string `json:"note"`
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
	if boot.choosing {
		state.Choosing = true
		return state
	}
	if boot.failed || boot.manualStart {
		state.Failed = true
		state.Stopped = boot.stopped
		state.Note = boot.note
		state.ManualStart = boot.manualStart
		state.StartsWhenDown = houseState().StartsWhenDown
		preferences.Get("houseVersion:"+origin, &state.LastHouseVersion)
		state.ShellUpdate = updater.AvailableVersion()
		return state
	}
	if boot.installing {
		state.Step = "Setting up the house for the first time"
		state.Detail = boot.log.tail(1)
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

func (attempt attemptLog) tail(n int) string {
	if attempt.from < 1 {
		return ""
	}
	file, err := os.Open(attempt.path)
	if err != nil {
		return ""
	}
	defer file.Close()
	if _, err := file.Seek(attempt.from-1, io.SeekStart); err != nil {
		return ""
	}
	data, err := io.ReadAll(file)
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	return strings.Join(lines[max(0, len(lines)-n):], "\n")
}

func (b *bootState) failWithLog(note string, stopped bool) {
	b.Lock()
	log := b.log
	b.Unlock()
	if tail := log.tail(10); tail != "" {
		note += "\nLog: " + log.path + "\n\n" + tail
	}
	b.fail(note, stopped)
}

// houseStopped turns the starting page into the error page when the house it
// waits for stops, with the log's last lines; Try again starts it again.
func houseStopped() bool {
	boot.Lock()
	starting := boot.starting
	boot.Unlock()
	if !starting {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	out, err := runHouse(ctx, "status", loadHouse())
	if err != nil || !strings.HasSuffix(out, "stopped") {
		return false
	}
	boot.Lock()
	boot.starting, boot.installing = false, false
	boot.Unlock()
	boot.failWithLog("The house stopped during startup.", true)
	return true
}

// updateHouse stages arbe's newest release beside the one the app keeps, when
// watchUpdates looks; the page then offers Update, which restarts into it.
// A house running arbe you installed is left alone. A release that needs a
// newer app than this one isn't staged: the app says so, once a release.
func updateHouse() {
	h := loadHouse()
	if !h.starts() || !local(origin) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	out, _ := runHouse(ctx, "update", h)
	cancel()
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
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err := runHouse(ctx, "login", loadHouse())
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
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	out, err := runHouse(ctx, "key", loadHouse())
	key := out[strings.LastIndex(out, "\n")+1:]
	if err != nil || !strings.HasPrefix(key, "aok_") {
		return
	}
	houseKey = key
	// ade_key_ is the cookie of a server from before arbe was called ade
	for _, name := range []string{"arbe_key_", "ade_key_"} {
		_ = mygo.Cookies.Set(mygo.Cookie{
			Name:     name + port(origin),
			Value:    key,
			Domain:   u.Hostname(),
			Secure:   u.Scheme == "https",
			HTTPOnly: true,
			SameSite: mygo.CookieSameSiteStrict,
		})
	}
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
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		out, _ := runHouse(ctx, "status", loadHouse())
		if path := logPath(out); path != "" {
			mygo.Shell.OpenPath(path)
		}
	}()
}
