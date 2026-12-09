package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

// The tray icon keeps Arbe running with its window closed, so notifications
// still arrive, and holds the house's controls: Open Arbe, Update and
// restart, Restart, Stop the house or Start the house, and Quit Arbe, which
// leaves the house running. Settings' House and Cmd-K call the same code
// through Desktop.
// When the icon can't be seen (no tray library, no panel to show it, Windows
// without its taskbar), closing the window quits the app, as before.

var (
	tray *mygo.Tray
	// quitting is a quit or relaunch under way, whose window closes for
	// real; OnBeforeQuit and OnClose run on the main thread.
	quitting bool
	// stoppedByHand is a house you stopped: the app doesn't start it again
	// until you ask, with Start the house or Try again.
	stoppedByHand atomic.Bool
	trayItems     struct{ update, restart, stop, start *mygo.MenuItem }
)

func makeTray() {
	item := func(label string, click func()) *mygo.MenuItem {
		return &mygo.MenuItem{Label: label, Hidden: true, Click: func(*mygo.MenuItem, *mygo.Window) { click() }}
	}
	trayItems.update = item("Update and restart", func() { _ = houseUpdate.Emit(win, "") })
	trayItems.restart = item("Restart", func() {
		go func() { tellIfFailed("Couldn't restart the house", restartHouse()) }()
	})
	trayItems.stop = item("Stop the house", func() { go stopHouse() })
	trayItems.start = item("Start the house", startFromTray)
	var err error
	tray, err = mygo.NewTray(mygo.TrayOptions{
		ID:      "arbe",
		Icon:    updateIcon,
		ToolTip: "Arbe",
		Menu: mygo.NewMenu([]*mygo.MenuItem{
			{Label: "Open Arbe", Click: func(*mygo.MenuItem, *mygo.Window) { showWindow() }},
			mygo.Separator(),
			trayItems.update,
			trayItems.restart,
			trayItems.stop,
			trayItems.start,
			mygo.Separator(),
			{Label: "Quit Arbe", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }},
		}),
	})
	if err != nil {
		log.Println("tray:", err)
		tray = nil
		return
	}
	// A click opens the window, a double-click too, and the menu waits for a
	// right-click, as on Windows; on Linux, a panel's activation, which
	// GNOME sends on a double-click and KDE on a click. A menu bar item on
	// macOS opens its menu on a click, where Open Arbe and the Dock's icon
	// bring the window back.
	if runtime.GOOS != "darwin" {
		tray.OnClick(showWindow)
	}
}

// HouseState is what the house's controls offer, in the tray, Settings'
// House and Cmd-K alike.
type HouseState struct {
	// Ours is the house this app started, answering on the window's port:
	// Restart and Stop the house act only on it.
	Ours bool `json:"ours"`
	// Down is nothing listening on the window's localhost port: Start the
	// house.
	Down bool `json:"down"`
	// Update is an update waiting, as the page says: the tray's Update and
	// restart, only for the house this app started, while the page is up.
	Update         bool `json:"update"`
	StartsWhenDown bool `json:"startsWhenDown"`
	// Local is a window's server on this machine, whose house the app
	// starts and whose log it opens.
	Local       bool   `json:"local"`
	CommandPath string `json:"commandPath,omitempty"`
}

var houseNow struct {
	sync.Mutex
	state HouseState
}

// houseChanged tells the page the controls changed; houseUpdate asks it to
// update and restart, which only the page knows how.
var (
	houseChanged = mygo.NewEvent[HouseState]("house")
	houseUpdate  = mygo.NewEvent[string]("house-update")
)

func houseState() HouseState {
	houseNow.Lock()
	defer houseNow.Unlock()
	return houseNow.state
}

// setHouse changes the controls' state and shows it in the tray and the page.
func setHouse(change func(*HouseState)) {
	houseNow.Lock()
	before := houseNow.state
	change(&houseNow.state)
	state := houseNow.state
	houseNow.Unlock()
	if state == before {
		return
	}
	if trayItems.stop != nil {
		trayItems.update.SetVisible(state.Update && state.Ours)
		trayItems.restart.SetVisible(state.Ours)
		trayItems.stop.SetVisible(state.Ours)
		trayItems.start.SetVisible(state.Down)
	}
	if win != nil {
		_ = houseChanged.Emit(win, state)
	}
}

func (Desktop) HouseState() HouseState { return houseState() }

// UpdateWaiting is the page saying whether an update waits for its Update.
func (Desktop) UpdateWaiting(waiting bool) { setHouse(func(s *HouseState) { s.Update = waiting }) }

func (Desktop) RestartHouse() error { return restartHouse() }

func (Desktop) StopHouse() error {
	if !houseState().Ours {
		return errors.New("Arbe can only stop a house it started")
	}
	go stopHouse()
	return nil
}

func (Desktop) StartHouse() { startFromTray() }

func (Desktop) SetStartWhenDown(on bool) { setStartWhenDown(on) }

func (Desktop) OpenHouseLog() { openHouseLog() }

func (Desktop) Quit() { mygo.App.Quit() }

// restartHouse restarts the house this app started in place, as Settings'
// Restart does: the owner's POST /api/restart.
func restartHouse() error {
	// Asked again, not as last seen: another arbe may hold the port since
	trayState(true)
	if !houseState().Ours || houseKey == "" {
		return errors.New("Arbe can only restart a house it started")
	}
	return askHouse("POST", "/api/restart", nil, 10*time.Second)
}

// houseRefused is the house's own answer to a request it turned down.
type houseRefused string

func (e houseRefused) Error() string { return string(e) }

// askHouse calls the house's API as its owner, decoding its answer into into.
func askHouse(method, path string, into any, timeout time.Duration) error {
	var body io.Reader
	if method == "POST" {
		body = strings.NewReader("{}")
	}
	req, err := http.NewRequest(method, origin+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+houseKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: timeout}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		var said struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(data, &said)
		if said.Error == "" {
			said.Error = resp.Status
		}
		return houseRefused(said.Error)
	}
	if into != nil {
		return json.Unmarshal(data, into)
	}
	return nil
}

func tellIfFailed(message string, err error) {
	if err == nil {
		return
	}
	mygo.RunOnMain(func() {
		_, _ = mygo.Dialog.Message(mygo.MessageOptions{Parent: win, Title: "Arbe", Message: message, Detail: err.Error()})
	})
}

// showWindow brings the window back from the tray, or from behind others.
func showWindow() {
	if win == nil {
		return
	}
	win.Show()
	win.Restore()
	win.Focus()
}

var houseSeen struct {
	sync.Mutex
	listening, ours bool
}

// listening is whether anything takes a connection on the server's port.
func listening() bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(u.Hostname(), port(origin)), time.Second)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// watchHouse keeps the house's controls right. MyGo says nothing when the
// tray's menu opens, so every 10 seconds it checks whether anything
// listens on the house's port, a bare connection with no request, and asks
// house.sh whether that's the house this app started only when it starts
// listening, so a stopped house never wakes WSL.
func watchHouse() {
	for {
		trayState(false)
		time.Sleep(10 * time.Second)
	}
}

// trayState offers Restart and Stop the house for the house this app started
// on the window's server's port, Start the house while nothing listens there, and neither for a
// server elsewhere or an arbe started some other way. fresh asks house.sh
// again, after a start or stop.
func trayState(fresh bool) {
	if !local(origin) {
		setHouse(func(s *HouseState) { s.Ours, s.Down = false, false })
		return
	}
	found := listening()
	houseSeen.Lock()
	came := found && (!houseSeen.listening || fresh)
	houseSeen.listening = found
	ours := houseSeen.ours
	houseSeen.Unlock()
	if came {
		out, err := runHouse("status", loadHouse(), 20*time.Second)
		ours = err == nil && strings.HasSuffix(out, "running")
		houseSeen.Lock()
		houseSeen.ours = ours
		houseSeen.Unlock()
	}
	setHouse(func(s *HouseState) { s.Ours, s.Down = found && ours, !found })
}

// stopHouse stops the house this app started, as kill -TERM on its pid file
// does, and keeps the app from starting it again until you ask.
func stopHouse() {
	stoppedByHand.Store(true)
	houseMu.Lock()
	_, err := runHouse("stop", loadHouse(), 40*time.Second)
	houseMu.Unlock()
	if err != nil {
		stoppedByHand.Store(false)
		trayState(true)
		tellIfFailed("Couldn't stop the house", err)
		return
	}
	boot.Lock()
	boot.starting, boot.installing = false, false
	boot.Unlock()
	boot.waitForStart()
	setHouse(func(s *HouseState) { s.Update = false })
	trayState(true)
	// The window shows that arbe is stopped, rather than arbe's page waiting
	// for a server that won't come back.
	mygo.RunOnMain(func() {
		if page := win.Page().URL(); sameOrigin(page) && !switching.Load() {
			go waitForServer(page)
		}
	})
}

// startFromTray starts the house again: through the starting page's Try
// again when it waits, else at once.
func startFromTray() {
	go func() {
		// Asked again, not as last seen: something may have taken the port since
		trayState(true)
		if !houseState().Down {
			return
		}
		stoppedByHand.Store(false)
		setHouse(func(s *HouseState) { s.Down = false })
		waiting.Lock()
		on := waiting.on
		waiting.Unlock()
		if on {
			Desktop{}.TryNow()
		} else {
			startHouse(true)
		}
		time.Sleep(2 * time.Second)
		trayState(true)
	}()
}

// closeToTray hides the window rather than closing it, while there's a tray
// to bring it back from; a quit closes it.
func closeToTray(e *mygo.CloseEvent) {
	if tray == nil || quitting || !trayShows() {
		return
	}
	e.PreventDefault()
	focused.Store(false)
	win.Hide()
}
