package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"sync"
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

// catchUpHouse brings the house up on its newest code the first time it
// answers after an app update the house wasn't brought along for, as when the
// system installs the app on quit, with the starting page saying so. The
// first launch of all checks too; the house just started has nothing to
// catch up on.
var catchUpOnce sync.Once

func catchUpHouse() {
	catchUpOnce.Do(func() {
		var last string
		preferences.Get("appVersion", &last)
		if last == mygo.App.Version() {
			return
		}
		boot.set("Updating your house…")
		if err := houseUpTo(mygo.App.Version()); err != nil {
			tellIfFailed("The house didn't update with the app", err)
		}
		_ = preferences.Set("appVersion", mygo.App.Version())
	})
}

// houseUpTo brings the house this app started up on its newest code for app
// version next: a release house onto the newest release that version runs, a
// checkout house onto what it has on disk, and waits until it answers on it.
// A house this app didn't start is left as it is. When the restart is due,
// restarting is called first, to show it.
func houseUpTo(next string, restarting ...func()) error {
	trayState(true)
	if !houseState().Ours || houseKey == "" {
		return nil
	}
	// A house that doesn't answer, as one already restarting, isn't one to bring along
	was, err := houseServer()
	if err != nil {
		return nil
	}
	want := ""
	switch {
	case was.Release != nil:
		out, err := runHouse("stage", loadHouse(), 15*time.Minute, "HOUSE_NEXT="+shellQuote(next))
		if err != nil {
			return fmt.Errorf("Couldn't fetch the newest house release: %w", err)
		}
		tag, ok := strings.CutPrefix(out[strings.LastIndex(out, "\n")+1:], "staged ")
		if !ok || tag == *was.Release {
			return nil
		}
		want = tag
		// The server takes up a staged release only once it has seen it in its folder
		for seen := 0; ; seen++ {
			if now, err := houseServer(); err == nil && now.Staged != nil && *now.Staged == want {
				break
			}
			if seen == 20 {
				return fmt.Errorf("The house didn't take up release %s.", want)
			}
			time.Sleep(500 * time.Millisecond)
		}
	case !was.Stale:
		return nil
	}
	for _, show := range restarting {
		show()
	}
	if err := askHouse("POST", "/api/restart", nil, 10*time.Second); err != nil {
		return err
	}
	return cameUp(want)
}

// houseCode is what the house says of its code in GET /api/server.
type houseCode struct {
	Stale   bool
	Staged  *string
	Release *string
}

func houseServer() (now houseCode, err error) {
	err = askHouse("GET", "/api/server", &now, 10*time.Second)
	return now, err
}

// cameUp waits for the restarted house to answer on release want, or, for a
// checkout, on its new code, and says what broke when it doesn't: a release
// that stops during startup gives way to the one before it.
func cameUp(want string) error {
	went, failed := false, 0
	for start := time.Now(); time.Since(start) < unanswered; time.Sleep(250 * time.Millisecond) {
		now, err := houseServer()
		if err != nil {
			failed++
		} else {
			failed = 0
		}
		// Twice in a row, so one slow answer from the house on its way out isn't taken for its restart
		went = went || failed >= 2
		switch {
		case err != nil:
		case want == "" && !now.Stale, now.Release != nil && *now.Release == want:
			return nil
		case went && now.Release != nil:
			return fmt.Errorf("House release %s stopped during startup, so the house went back to %s. Its log says why.", want, *now.Release)
		}
	}
	if !went {
		return errors.New("The house didn't restart within five minutes. Its log says why.")
	}
	return errors.New("The house didn't come back within five minutes. Its log says why.")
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
