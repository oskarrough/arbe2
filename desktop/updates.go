package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/netproxy"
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
	dir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		return ""
	}
	var state struct {
		SkippedVersion string `json:"skippedVersion"`
	}
	data, _ := os.ReadFile(filepath.Join(dir, "updater.json"))
	_ = json.Unmarshal(data, &state)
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
