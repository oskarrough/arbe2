// The Arbe app: arbe in its own window. One window around an arbe server's URL
// that remembers where it was, sends other sites to the browser, waits with a
// page of its own while the server is down, turns threads that finish or ask
// you something into the system's notifications, keeps to the tray when
// closed, and updates itself.
//
//	go run . -url http://localhost:23000
//
// The URL is kept in the app's data folder, so later starts need no flag, and
// a start with the same flag again keeps the server you switched to since.
package main

import (
	"cmp"
	"context"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
)

//go:embed preload.js
var preload string

// updateIcon is the update window's icon, small: the window inlines it in a
// page that WebView2 refuses past about 1.5 MB, and the full 1.2 MB icon.png
// left it black on Windows.
//
//go:embed update-icon.png
var updateIcon []byte

var (
	win     *mygo.Window
	origin  string // the arbe server, as scheme://host:port
	focused atomic.Bool
	// switching is on while the switch-server form is up or a switch is
	// under way: arbe coming up then waits behind the form, and closing
	// keeps the server just chosen.
	switching atomic.Bool
	// firstLaunch is a start with no server chosen yet, flagged or saved:
	// with nothing answering, it asks before starting a house here.
	firstLaunch bool
)

type settings struct {
	URL   string `json:"url"`             // the server
	Last  string `json:"last"`            // the page the window showed when it closed
	Theme string `json:"theme,omitempty"` // the theme pinned in arbe, for the starting page
	// Flagged is the last -url the app took up. A relaunch, after Switch
	// server or an update, starts with the same arguments, so the same flag
	// again changes nothing.
	Flagged string `json:"flagged,omitempty"`
}

func appFile(name string) string {
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return ""
	}
	return filepath.Join(dir, name)
}

func saveSettings(s settings) {
	data, _ := json.Marshal(s)
	_ = os.WriteFile(appFile("settings.json"), data, 0o600)
}

func readAppJSON(name string, target any) {
	if data, err := os.ReadFile(appFile(name)); err == nil {
		_ = json.Unmarshal(data, target)
	}
}

func loadSettings() (saved settings) {
	readAppJSON("settings.json", &saved)
	return saved
}

const defaultHouseURL = "http://localhost:23000"

func startURL(flagged string) string {
	saved := loadSettings()
	if flagged != "" && flagged != saved.Flagged {
		saved.URL, saved.Last, saved.Flagged = flagged, "", flagged
		saveSettings(saved)
		return flagged
	}
	return cmp.Or(saved.Last, saved.URL, defaultHouseURL)
}

func originOf(raw string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", false
	}
	return u.Scheme + "://" + u.Host, true
}

// inviteKey is the key an invite link carries after #key=, the owner's or an
// invite's, else "".
func inviteKey(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	values, _ := url.ParseQuery(u.Fragment)
	key := values.Get("key")
	if !strings.HasPrefix(key, "aik_") && !strings.HasPrefix(key, "aok_") {
		return ""
	}
	return key
}

// A relaunch takes the invite from a private file, never settings.json or the process list.
// A relaunch that doesn't happen leaves the current process to remove it.
func handKey(key string) error {
	file := appFile("invite.key")
	if file == "" {
		return fmt.Errorf("no folder to keep the invite in")
	}
	_ = os.Remove(file)
	if err := os.WriteFile(file, []byte(key), 0o600); err != nil {
		return fmt.Errorf("couldn't keep the invite for the restart: %w", err)
	}
	go func() {
		time.Sleep(15 * time.Second)
		_ = os.Remove(file)
	}()
	return nil
}

// takeKey is the key the app that relaunched this one left, deleted as it's
// read; one older than a minute is a relaunch that never came, and opens
// nothing.
func takeKey() string {
	file := appFile("invite.key")
	if file == "" {
		return ""
	}
	info, err := os.Stat(file)
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(file)
	_ = os.Remove(file)
	if err != nil || time.Since(info.ModTime()) > time.Minute {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func sameOrigin(raw string) bool {
	found, ok := originOf(raw)
	return ok && found == origin
}

// Desktop is what the arbe page, and the starting page, may call.
type Desktop struct{}

// Notify shows a notification about a thread, unless the window has the
// focus: then you are looking at it already.
func (Desktop) Notify(thread int, title, body string) error {
	if focused.Load() || !mygo.NotificationsSupported() {
		return nil
	}
	return mygo.NewNotification(mygo.NotificationOptions{
		ID:    fmt.Sprint(thread),
		Title: title,
		Body:  body,
		Group: "threads",
	}).Show()
}

// WriteText and ReadText stand in for navigator.clipboard on plain http over
// Tailscale, where the page isn't a secure context and the browser hides it.
func (Desktop) WriteText(text string) { mygo.Clipboard.WriteText(text) }
func (Desktop) ReadText() string      { return mygo.Clipboard.ReadText() }

// Version is this app's version, for the page to show.
func (Desktop) Version() string { return mygo.App.Version() }

// shellUpdate tells the page the newer version of this app the last check
// found, "" for none, for its Update button.
var shellUpdate = mygo.NewEvent[string]("shell-update")

// ShellUpdate is the newer version of this app the last check found, or "".
func (Desktop) ShellUpdate() string { return updater.AvailableVersion() }

// InstallUpdate brings the house this app started up on its newest code
// for the newer app first, the starting page saying so while it restarts,
// then opens the update window, which installs the app and relaunches into
// it, so the new window opens on a house that's ready. A house that doesn't
// come up keeps the app as it is. Putting the app's update off in that window
// leaves the house a release ahead, which the next Update catches up. The updater has no way to check without
// that window but to install without asking, so the window stays.
func (Desktop) InstallUpdate() error {
	next := updater.AvailableVersion()
	if next == "" || !local(origin) {
		updater.CheckForUpdates()
		return nil
	}
	if !updatingHouse.CompareAndSwap(false, true) {
		return nil
	}
	defer updatingHouse.Store(false)
	page := make(chan string, 1)
	mygo.RunOnMain(func() { page <- win.Page().URL() })
	back := <-page
	restarted := false
	err := houseUpTo(next, func() {
		restarted = true
		mygo.RunOnMain(func() { _ = win.Page().LoadURL(startingURL()) })
		boot.set("Updating your house…")
	})
	if err != nil {
		err = fmt.Errorf("Arbe %s stays as it is. %w", mygo.App.Version(), err)
	}
	if restarted {
		waitForServer(back)
		// The page that asked is gone with the restart
		tellIfFailed("The house didn't update, so the app didn't either", err)
		err = nil
	}
	if err != nil {
		return err
	}
	updater.CheckForUpdates()
	return nil
}

// updatingHouse is an Update bringing the house along, which a second press waits out.
var updatingHouse atomic.Bool

// Menu shows labels as the system's context menu at the pointer, an empty one
// as a separator, and answers the index of the item picked, or -1.
func (Desktop) Menu(ctx context.Context, labels []string) int {
	picked := make(chan int, 1)
	items := make([]*mygo.MenuItem, len(labels))
	for i, label := range labels {
		if label == "" {
			items[i] = mygo.Separator()
			continue
		}
		items[i] = &mygo.MenuItem{Label: label, Click: func(*mygo.MenuItem, *mygo.Window) { picked <- i }}
	}
	mygo.NewMenu(items).Popup(mygo.CallerWindow(ctx))
	// A click may be delivered just after the menu closes, as on Windows
	select {
	case i := <-picked:
		return i
	case <-time.After(300 * time.Millisecond):
		return -1
	}
}

// SetServer points the app at another arbe server, from its address or an
// invite link, and starts it again there, so the new server's page is the one
// trusted; an invite's key comes along to bring the window in. First-time
// setup of the house here stops first, a start still under way included.
func (Desktop) SetServer(raw string) error {
	found, ok := originOf(raw)
	if !ok {
		shown, _, _ := strings.Cut(strings.TrimSpace(raw), "#")
		return fmt.Errorf("%q is not an http or https address", shown)
	}
	if err := rememberManual(found); err != nil {
		return err
	}
	key := inviteKey(raw)
	fromForm := switching.Swap(true)
	if !fromForm {
		setReturnTo("")
	}
	if err := leaveHouse(); err != nil {
		// From the error page, arbe that came up meanwhile still opens
		if !fromForm {
			switching.Store(false)
			returnToMu.Lock()
			came := returnTo
			returnToMu.Unlock()
			if came != "" {
				mygo.RunOnMain(func() { _ = win.Page().LoadURL(came) })
			}
		}
		return err
	}
	return relaunchAt(found, key)
}

func relaunchAt(found, key string) error {
	s := loadSettings()
	s.URL, s.Last = found, ""
	saveSettings(s)
	if key != "" {
		if err := handKey(key); err != nil {
			return err
		}
	}
	mygo.App.Relaunch()
	return nil
}

const feedbackURL = "https://inkast.0sk.ar/6p2svsdt"

// SendFeedback posts plain-text feedback to inkast from Go so it never hits
// custom-scheme CORS quirks in the system webview.
func (Desktop) SendFeedback(text string) error {
	body := strings.TrimSpace(text)
	if body == "" {
		return fmt.Errorf("write something first")
	}
	if len(body) > 3900 {
		cut := 3900
		for cut > 0 && (body[cut]&0xc0) == 0x80 {
			cut--
		}
		body = body[:cut]
	}
	client := http.Client{Timeout: 10 * time.Second}
	resp, err := client.Post(feedbackURL, "text/plain; charset=utf-8", strings.NewReader(body))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("feedback server answered %d", resp.StatusCode)
	}
	return nil
}

var (
	returnToMu sync.Mutex
	returnTo   string
)

// openSwitchServer shows the starting page in its switch-server mode, from the
// House menu, keeping the current arbe URL so Cancel goes back to it.
func openSwitchServer() {
	if win == nil {
		return
	}
	mygo.RunOnMain(func() {
		current := win.Page().URL()
		if !sameOrigin(current) {
			current = ""
		}
		setReturnTo(current)
		switching.Store(true)
		_ = win.Page().LoadURL(startingURL() + "&switch=1")
	})
}

func setReturnTo(page string) {
	returnToMu.Lock()
	returnTo = page
	returnToMu.Unlock()
}

// JoinHouse opens the switch-server form from arbe's page, where the House
// menu is out of sight under the page's own title bar.
func (Desktop) JoinHouse() { openSwitchServer() }

// chose is the first launch's Start my own.
var chose = make(chan struct{}, 1)

// StartOwn answers the first launch's question: start a house here. Joining
// one is the switch-server form, on the same page.
func (Desktop) StartOwn() {
	s := loadSettings()
	s.URL = origin
	saveSettings(s)
	select {
	case chose <- struct{}{}:
	default:
	}
}

func (Desktop) CancelSwitch() {
	if win == nil {
		return
	}
	switching.Store(false)
	waiting.Lock()
	isWaiting := waiting.on
	waiting.Unlock()
	returnToMu.Lock()
	target := returnTo
	returnToMu.Unlock()
	if isWaiting || target == "" {
		target = startingURL()
	}
	mygo.RunOnMain(func() { _ = win.Page().LoadURL(target) })
}

// The starting page: in front of arbe while it comes up, with the step it's
// on, until your threads load; the error page once something went wrong. It
// asks how far along things are twice a second.
var tryNow = make(chan struct{}, 1)

// TryNow flips the page straight back into Starting arbe and kicks the startup
// loop to start the house again.
func (Desktop) TryNow() {
	stoppedByHand.Store(false)
	boot.retry()
	select {
	case tryNow <- struct{}{}:
	default:
	}
}

var waiting struct {
	sync.Mutex
	on     bool
	target string
}

// How the server answers. Only arbe gets the window, and with it Desktop and
// the owner key, so it shows it's arbe first, keyless: every arbe serves its
// runner script at /connect-runner. Anything else answering there, a 404 or a
// 503 say, is a stranger, and holds the port arbe would start on.
type houseAnswer int

const (
	silent   houseAnswer = iota // nothing listens
	stranger                    // something other than arbe answers
	starting                    // arbe, not yet with your threads
	threads                     // arbe, with your threads, or without a key its page asking for one
)

// arbeSays is how arbe's runner script begins, in server.js runnerScript, up
// to its name.
const arbeSays = "#!/bin/sh\n# Connects a machine without "

func identifyHouse(client *http.Client, address string) houseAnswer {
	resp, err := client.Get(address + "/connect-runner")
	if err != nil {
		return silent
	}
	head := make([]byte, len(arbeSays))
	_, err = io.ReadFull(resp.Body, head)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || err != nil || string(head) != arbeSays {
		return stranger
	}
	return starting
}

func probeHouse(wait time.Duration) houseAnswer {
	client := http.Client{Timeout: wait}
	if found := identifyHouse(&client, origin); found != starting {
		return found
	}
	req, err := http.NewRequest("GET", origin+"/api/threads", nil)
	if err != nil {
		return starting
	}
	if houseKey != "" {
		req.Header.Set("Authorization", "Bearer "+houseKey)
	}
	resp, err := client.Do(req)
	if err != nil {
		return starting
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK && (houseKey != "" || resp.StatusCode >= 500) {
		return starting
	}
	// The page itself, which a house whose files moved can't serve though its API answers
	resp, err = client.Get(origin + "/")
	if err != nil {
		return starting
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return starting
	}
	return threads
}

//go:embed starting
var startingFiles embed.FS

// startingURL is the starting page, in the theme you last pinned in arbe.
func startingURL() string {
	return "/starting.html?theme=" + url.QueryEscape(loadSettings().Theme)
}

// background is the window's colour behind the page: the pinned theme's, or
// the system's light or dark.
func background(theme string) string {
	switch theme {
	case "light":
		return "#ffffff"
	case "dark":
		return "#121212"
	}
	return "light-dark(#ffffff, #121212)"
}

// Theme is the theme pinned in arbe, "" for the system's, which the arbe page
// tells the app so the starting page wears it while arbe is down.
func (Desktop) Theme(theme string) {
	if theme != "light" && theme != "dark" {
		theme = ""
	}
	if s := loadSettings(); s.Theme != theme {
		s.Theme = theme
		saveSettings(s)
	}
	if win != nil {
		_ = win.SetBackgroundColor(background(theme))
	}
}

// The starting page shows its words only after a quick start's first
// moments, so a warm start goes straight to arbe; once they're on screen they
// stay a moment, so they never blink.
const (
	quiet = 400 * time.Millisecond
	least = 600 * time.Millisecond
)

// Threads that don't load this long after arbe answers turn the page into the
// error page. Before arbe answers, a first start after an update can convert
// your data for a while, and a first start ever installs arbe and its tools,
// so that wait is longer.
const (
	stuck      = 30 * time.Second
	unanswered = 5 * time.Minute
	installing = 15 * time.Minute
)

// waitForServer shows the starting page and goes into arbe once it answers
// with your threads, starting the house on this machine if nothing answers.
// arbe's page then says "Starting arbe" itself until it has drawn them.
func waitForServer(target string) {
	waiting.Lock()
	waiting.target = target
	if waiting.on {
		waiting.Unlock()
		return
	}
	waiting.on = true
	waiting.Unlock()

	shown := time.Now()
	// The page that runs Update and restart is gone until arbe is back
	setHouse(func(s *HouseState) { s.Update = false })
	boot.Lock()
	boot.log, boot.manualStart = attemptLog{}, false
	boot.step, boot.failed, boot.stopped, boot.installing, boot.starting = "", false, false, false, false
	boot.Unlock()
	mygo.RunOnMain(func() { _ = win.Page().LoadURL(startingURL()) })

	home := local(origin)
	if home && useWSL {
		boot.set("Waking WSL")
	}
	if home && houseKey == "" {
		ownerKey()
	}
	if untilReady(home) {
		// A house started just now wrote its owner key on the way up
		ownerKey()
	}
	if home {
		if err := rememberManual(origin); err != nil {
			log.Printf("couldn't remember manual house: %v", err)
		} else {
			catchUpHouse()
		}
	}
	if since := time.Since(shown); since > quiet && since < quiet+least {
		time.Sleep(quiet + least - since)
	}
	waiting.Lock()
	waiting.on = false
	target = waiting.target
	waiting.Unlock()
	mygo.RunOnMain(func() {
		// The switch-server form stays; Cancel goes into arbe
		if switching.Load() {
			setReturnTo(target)
			return
		}
		_ = win.Page().LoadURL(target)
	})
}

// untilReady waits until ready, saying on the starting page what it waits
// for, and turning it into the error page when something went wrong: the
// house stopped, arbe hasn't come up in a long while, it answers but not with
// your threads, or a server elsewhere doesn't answer.
func untilReady(home bool) (waited bool) {
	// A server elsewhere that doesn't answer soon gets the error page soon
	first, later := 5*time.Second, 2*time.Second
	if !home {
		first, later = later, first
	}
	choose := firstLaunch
	firstLaunch = false
	found := probeHouse(first)
	switch {
	case found == threads:
		return false
	case found == stranger:
	case !home:
		boot.fail("", false)
	case found == silent:
		if choose && loadHouse().starts() {
			boot.Lock()
			boot.choosing = true
			boot.Unlock()
			boot.tell()
			<-chose
			boot.Lock()
			boot.choosing = false
			boot.Unlock()
		}
		boot.set("Connecting to the house")
		startHouse(false)
	}
	began := time.Now()
	var answered time.Time
	for checks := 1; ; checks++ {
		wasStranger := found == stranger
		if found = probeHouse(later); found == threads {
			break
		}
		down := home && found == silent && !listening()
		if !down {
			boot.Lock()
			boot.manualStart = false
			boot.Unlock()
		}
		if wasStranger && found != stranger {
			began, answered = time.Now(), time.Time{}
			boot.retry()
			if down {
				startHouse(false)
			}
		}
		stopped := boot.isStopped()
		pause := time.Second
		if stopped {
			pause = 2 * time.Second
		} else if found == stranger {
			// Starting arbe here wouldn't help: the port is taken
			boot.fail("Another service is using "+origin+". Stop it or join another house.", true)
		} else if found != silent {
			if answered.IsZero() {
				answered = time.Now()
			}
			boot.set("Loading your threads")
			if time.Since(answered) > stuck {
				boot.failWithLog("The house answers at " + origin + " but hasn't loaded your threads in " + stuck.String() + ".")
			}
		} else {
			answered = time.Time{}
			boot.set("Connecting to the house")
			boot.Lock()
			attempting, manualStart := boot.starting, boot.manualStart
			if boot.log.began.After(began) {
				began = boot.log.began
			}
			limit := unanswered
			if boot.installing {
				limit = installing
			}
			boot.Unlock()
			if down && !attempting && (!houseState().StartsWhenDown || stoppedByHand.Load()) {
				boot.waitForStart()
			} else if !manualStart && home && time.Since(began) > limit {
				boot.failWithLog("The house hasn't answered at " + origin + " in " + limit.String() + ".")
			}
		}
		select {
		case <-time.After(pause):
		case <-tryNow:
			began, answered = time.Now(), time.Time{}
			if home {
				startHouse(true)
			}
		}
		if !stopped && checks%2 == 0 && houseStopped() {
			answered = time.Time{}
		}
	}
	return true
}

// folder is the lowercase name of the app's folders, the CLI's too: on Linux
// the app keeps its files in ~/.config/arbe beside arbe.json, .env and the
// runner keys, rather than in a second ~/.config/Arbe.
const folder = "arbe"

// useArbeFolders points the app's settings and logs at "arbe" folders, before
// anything reads them. Linux's webview keeps its cookies, the keys of the
// houses you joined, in ~/.config/<the name MyGo starts with>, which no path
// setting reaches, so there it starts as "arbe" and is "Arbe" again once
// ready, for the menus and update windows; only the notifications' sender
// stays lowercase.
func useArbeFolders() {
	// SetPath skips the folder making Path does
	use := func(name mygo.PathName, dir string) {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			log.Printf("couldn't make %s: %v", dir, err)
		}
		mygo.App.SetPath(name, dir)
	}
	if dir, err := os.UserConfigDir(); err == nil {
		use(mygo.PathUserData, filepath.Join(dir, folder))
		if runtime.GOOS != "darwin" {
			use(mygo.PathLogs, filepath.Join(dir, folder, "logs"))
		}
	}
	if home, err := os.UserHomeDir(); err == nil && runtime.GOOS == "darwin" {
		use(mygo.PathLogs, filepath.Join(home, "Library", "Logs", folder))
	}
	if runtime.GOOS == "linux" {
		name := mygo.App.Name()
		mygo.App.SetName(folder)
		mygo.App.WhenReady(func() { mygo.App.SetName(name) })
	}
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--run-house" && runtime.GOOS == "windows" {
		if err := runWindowsHouse(); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println(mygo.App.Version())
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "--install-command" {
		if _, err := installCommand(true); err != nil {
			log.Fatal(err)
		}
		return
	}
	flagHouse := flag.String("house", "", `folder for starting the house, e.g. ~/sites/arbe2 ("off" disables automatic startup)`)
	flagHouseCommand := flag.String("house-command", "", `with -house, the command that starts it, like "arbe server run" (default: arbe by its path)`)
	flagURL := flag.String("url", "", "house address, e.g. http://localhost:23000 or http://box.tailnet.ts.net:23000")
	flag.Parse()

	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	// A build from source keeps its settings apart from the installed app's
	if !mygo.IsDev() {
		useArbeFolders()
	}
	commandPath, err := installCommand(false)
	if err != nil {
		log.Printf("couldn't install the arbe command: %v", err)
	}
	firstLaunch = *flagURL == "" && loadSettings().URL == ""
	useWSL = windowsUsesWSL()
	key := takeKey()
	mygo.Bind(Desktop{})
	mygo.App.OnQuit(func() { stopWaking() })
	mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) { quitting = true })
	mygo.App.OnQuitCanceled(func() { quitting = false })
	// The Dock's icon brings back a window closed to the tray (macOS)
	mygo.App.OnActivate(func(visible bool) {
		if !visible {
			showWindow()
		}
	})
	// The starting page, its fonts and arbe's styles, which it can't load from
	// arbe while arbe is down
	files, _ := fs.Sub(startingFiles, "starting")
	mygo.SetFrontend(files)
	// Its own check, through GitHub's API, an hour after the last: it offers
	// again a version you put off. watchUpdates opens it as soon as one is out.
	mygo.Use(updater.New(updater.Options{Interval: time.Hour, Icon: updateIcon}))

	mygo.App.WhenReady(func() {
		if runtime.GOOS == "linux" && !mygo.WebViewAvailable() {
			fmt.Fprintln(os.Stderr, "Arbe needs WebKitGTK: install libwebkit2gtk-4.1-0 on Debian or Ubuntu, or webkit2gtk4.1 on Fedora.")
			os.Exit(1)
		}
		updater.OnChange(func() {
			if win != nil {
				_ = shellUpdate.Emit(win, updater.AvailableVersion())
			}
		})
		if *flagHouse != "" {
			h := loadHouse()
			on := *flagHouse != "off"
			h.Start = &on
			if on {
				h.Dir, h.Command = *flagHouse, *flagHouseCommand
			}
			saveHouse(h)
		}
		// Alt, or F10, opens it in the window's corner
		mygo.App.SetMenu(houseMenu())
		go watchUpdates()
		start := startURL(*flagURL)
		found, ok := originOf(start)
		if !ok {
			start, found = defaultHouseURL, defaultHouseURL
		}
		origin = found
		if key != "" {
			page, _, _ := strings.Cut(start, "#")
			start = page + "#key=" + url.QueryEscape(key)
		}

		win = mygo.NewWindow(mygo.WindowOptions{
			Title:           "Arbe",
			Width:           1280,
			Height:          860,
			MinWidth:        360,
			MinHeight:       400,
			StateKey:        "main",
			BackgroundColor: background(loadSettings().Theme),
			TitleBarStyle:   mygo.TitleBarHidden,
			TitleBarHeight:  48,
			// Centered in the page's 48px top row, as Windows' and Linux's are
			TrafficLightPosition: &mygo.Point{X: 18, Y: 17},
			Hidden:               true,
			Page: mygo.PageOptions{
				// The arbe server is ours: its page may call Desktop and gets
				// notifications and the clipboard without asking.
				TrustedOrigins: []string{origin},
				PreloadScript:  preload,
				// Ctrl+wheel zooms the page, on a Windows webview too
				ZoomControl: true,
			},
		})
		win.OnReadyToShow(win.Show)
		win.OnFocus(func() { focused.Store(true); mygo.ClearNotifications(); wantLook() })
		win.OnBlur(func() { focused.Store(false) })
		// Open where you left off next time, as a browser tab would.
		win.OnClose(func(e *mygo.CloseEvent) {
			if last := win.Page().URL(); sameOrigin(last) && !switching.Load() {
				s := loadSettings()
				s.URL, s.Last = origin, last
				saveSettings(s)
			}
			closeToTray(e)
		})
		makeTray()
		setHouse(func(s *HouseState) {
			s.StartsWhenDown, s.Local = loadHouse().starts(), local(origin)
			if s.Local {
				s.CommandPath = commandPath
			}
		})
		go watchHouse()

		page := win.Page()
		go waitForServer(start)
		// The window keeps its own name rather than the page's "arbe".
		page.OnPageTitleUpdated(func(e *mygo.TitleEvent) { e.PreventDefault() })
		// A server that doesn't answer gets the starting page, not the
		// webview's bare error; one that answers had some other failure.
		page.OnDidFailLoad(func(e *mygo.LoadError) {
			if !sameOrigin(e.URL) {
				return
			}
			go func() {
				if probeHouse(3*time.Second) != threads {
					waitForServer(e.URL)
				}
			}()
		})
		// target=_blank and window.open: arbe's own pages stay in the window,
		// everything else goes to the browser.
		page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
			if sameOrigin(req.URL) {
				_ = page.LoadURL(req.URL)
			} else if req.UserInitiated {
				go mygo.Shell.OpenExternal(req.URL)
			}
			return nil
		})
		// A plain link to another site goes to the browser too.
		page.OnWillNavigate(func(e *mygo.NavigateEvent) {
			if sameOrigin(e.URL) || !e.UserInitiated {
				return
			}
			if u, err := url.Parse(e.URL); err == nil && (u.Scheme == "http" || u.Scheme == "https" || u.Scheme == "mailto") {
				e.PreventDefault()
				go mygo.Shell.OpenExternal(e.URL)
			}
		})
	})

	mygo.App.OnNotificationClick(func(id string) {
		if win == nil {
			return
		}
		showWindow()
		if switching.Load() {
			return
		}
		target := origin + "/?thread=" + url.QueryEscape(id)
		go func() {
			if probeHouse(3*time.Second) != threads {
				waitForServer(target)
				return
			}
			mygo.RunOnMain(func() { _ = win.Page().LoadURL(target) })
		}()
	})
	mygo.App.OnSecondInstance(func(args []string, dir string) { showWindow() })

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
