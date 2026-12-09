package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
	"github.com/egoist/mygo/plugins/preferences"
	"github.com/egoist/mygo/plugins/updater"
)

// Both updates, the app's and arbe's, are looked for 10 seconds after launch,
// every 10 minutes, and when the window comes to the front, unless the last
// look was under 5 minutes ago. Neither look uses GitHub's API, which allows
// 60 requests an hour per address without a login: the app reads the
// manifest of the repo's latest release, a plain download, and house.sh lists
// arbe's tags the way git does, asking the API only once a new tag shows up.
const (
	lookEvery = 10 * time.Minute
	lookAgain = 5 * time.Minute
)

// lookNow asks for a look now; the window's focus sends it.
var lookNow = make(chan struct{}, 1)

func wantLook() {
	select {
	case lookNow <- struct{}{}:
	default:
	}
}

// watchUpdates looks for both updates, forever. Its clock is the wall's, so a
// computer that slept for an hour looks as soon as it wakes.
func watchUpdates() {
	time.Sleep(10 * time.Second)
	if appUpdated() {
		catchUpHouse()
	}
	tick := time.NewTicker(time.Minute)
	for {
		lookForApp()
		updateHouse()
		last := time.Now().Round(0)
		for since := time.Duration(0); since < lookEvery; {
			select {
			case <-tick.C:
				since = time.Now().Round(0).Sub(last)
			case <-lookNow:
				if since = time.Now().Round(0).Sub(last); since >= lookAgain {
					since = lookEvery
				}
			}
		}
	}
}

// appUpdated is whether this launch is the first of this app's version that
// brought its house up to date: after an update, or the first launch of all,
// when the house just started has nothing to catch up on anyway.
func appUpdated() bool {
	var last string
	preferences.Get("appVersion", &last)
	return last != mygo.App.Version()
}

// catchUpHouse brings the house this app started up on its newest code once
// the app has updated, so an update is one Update and one restart: a release
// fetches the newest one this app is new enough for, and a checkout restarts
// on what it has on disk. A house started some other way is left as it is.
// It's tried again at the next launch when the house wouldn't say.
func catchUpHouse() {
	for range 24 {
		if trayState(true); houseState().Ours && houseKey != "" {
			break
		}
		time.Sleep(5 * time.Second)
	}
	ours := houseState().Ours && houseKey != ""
	// The app's own house, still starting, is caught up next launch
	if (!ours && loadHouse().starts() && local(origin)) || (ours && !houseCaughtUp()) {
		return
	}
	_ = preferences.Set("appVersion", mygo.App.Version())
}

func houseCaughtUp() bool {
	var server struct {
		Stale   bool
		Staged  *string
		Release *string
		Install any
	}
	if err := askHouse("GET", "/api/server", &server, 30*time.Second); err != nil {
		log.Printf("house update after the app's: %v", err)
		return false
	}
	if server.Release != nil || server.Install != nil {
		// Fetching and installing a release's packages takes a while; the house restarts itself once it has.
		err := askHouse("POST", "/api/update", nil, 15*time.Minute)
		var refused houseRefused
		// A fetch that failed still restarts into a release staged before; a request cut off may be a restart
		// someone else started, so it isn't followed by another
		if err == nil || server.Staged == nil || !errors.As(err, &refused) {
			if err != nil {
				log.Printf("house update after the app's: %v", err)
			}
			return err == nil
		}
	} else if !server.Stale {
		return true
	}
	if err := askHouse("POST", "/api/restart", nil, 10*time.Second); err != nil {
		log.Printf("house restart after the app's update: %v", err)
		return false
	}
	return true
}

// offered is the newest app version the update window has shown for.
var offered string

// lookForApp opens the update window for a newer Arbe app it hasn't shown
// yet, or one you skipped. The updater's own check, an hour after its last,
// asks GitHub's API and offers again a version you put off.
func lookForApp() {
	if !mygo.Updater.Enabled() {
		return
	}
	version := latestApp()
	if version == "" || !newer(version, mygo.App.Version()) || version == offered ||
		version == updater.AvailableVersion() || version == skippedApp() {
		return
	}
	offered = version
	updater.CheckForUpdates()
}

// latestApp is the version of the repo's latest release, the Arbe app's: the
// workflow marks each one latest, and arbe's own releases are tags, not
// GitHub releases.
func latestApp() string {
	target := runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOOS == "darwin" {
		target = "darwin-universal"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://github.com/oskarrough/arbe2/releases/latest/download/update-"+target+".json", nil)
	req.Header.Set("User-Agent", "arbe-desktop")
	// The system's proxy, as the updater's own downloads use
	res, err := (&http.Client{Transport: netproxy.Transport()}).Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	var manifest struct{ Version string }
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&manifest) != nil {
		return ""
	}
	return manifest.Version
}

// skippedApp is the version you chose Skip This Version for, which the
// updater keeps in updater.json.
func skippedApp() string {
	var state struct {
		SkippedVersion string `json:"skippedVersion"`
	}
	readAppJSON("updater.json", &state)
	return state.SkippedVersion
}

// newer reports whether version a comes after b: by major, minor and patch,
// then a release after the same numbers with a suffix, such as 0.1.13-local.
func newer(a, b string) bool {
	an, as, _ := strings.Cut(a, "-")
	bn, bs, _ := strings.Cut(b, "-")
	ap, bp := strings.Split(an, "."), strings.Split(bn, ".")
	for i := range max(len(ap), len(bp)) {
		var x, y int
		if i < len(ap) {
			x, _ = strconv.Atoi(ap[i])
		}
		if i < len(bp) {
			y, _ = strconv.Atoi(bp[i])
		}
		if x != y {
			return x > y
		}
	}
	return as == "" && bs != ""
}
