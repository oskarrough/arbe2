# Check the Docker box

Check `arbe runner --docker`'s box with plain `docker` commands, never a pty harness or a fresh `--no-cache` build.

- Rebuild the image from your `runner/box.js`. A change of Pi version refreshes all the tools:
  ```sh
  PI_VERSION=$(node --input-type=module -e "import { VERSION } from '@earendil-works/pi-coding-agent'; console.log(VERSION)")
  node -e "process.stdout.write(require('fs').readFileSync('runner/box.js','utf8').match(/dockerfile = String.raw\`([^\`]*)\`/)[1])" | docker build --pull --build-arg PI_VERSION="$PI_VERSION" -q -t arbe-runner -
  ```
- Give it a scratch home, never a real runner's `arbe-runner-<name>` volume, which holds that runner's logins: `docker volume create arbe-runner-scratch`.
- The box's home is your home path and its user your uid, so each `docker run` below takes `A="-e HOME=$HOME -e ARBE_USER=$(id -un) -e ARBE_UID=$(id -u) -e ARBE_GID=$(id -g) -w $HOME"`, the volume at `$HOME`, and starts with `docker run --rm --network none --entrypoint settle -v arbe-runner-scratch:$HOME $A arbe-runner`, which hands the volume to you.
- Tools and files, as the agents' user, skipping the firewall: `docker run --rm --entrypoint sh -u $(id -u) -v arbe-runner-scratch:$HOME $A arbe-runner -c 'id; which pi claude agy git jj; git --version; jj --version'`.
- Through the firewall, as the box really starts: `docker run --rm --cap-add NET_ADMIN -v arbe-runner-scratch:$HOME $A arbe-runner sh -c 'curl -sS -m 3 http://host.docker.internal:23000 || echo blocked'`.
- After changing the image, start every CLI it advertises in a fresh scratch volume (`docker volume rm arbe-runner-scratch; docker volume create arbe-runner-scratch`). `--version` passes with a native part missing; started for real, each of the first four should still be up after 8 seconds (`124`), and agent-browser should read a page:
  `docker run --rm --cap-add NET_ADMIN -v arbe-runner-scratch:$HOME $A arbe-runner sh -c 'for c in claude codex agy pi; do timeout 8 script -qec $c /dev/null >/dev/null 2>&1; echo "$c $?"; done; gh >/dev/null && echo gh ok; agent-browser open https://example.com >/dev/null && agent-browser get title; agent-browser close >/dev/null'`
- Then the start command itself, until it prints `as boxy, in a box`. A box can't reach a house on this machine, so the scratch house runs in a container, and its address is pointed back at the published port (`10.255.255.254` is this WSL's loopback; `127.0.0.1` doesn't take). From your workspace:
  ```sh
  S=$(realpath ..)/<your-name>-box; mkdir -p $S/data $S/proj
  docker run -d --name arbe-scratch-house -p 27400:27400 --entrypoint sh -u $(id -u) -v $PWD:$PWD -v $S:$S -w $PWD -e HOME=$S -e HOST=0.0.0.0 -e PORT=27400 -e DB_PATH=$S/data/arbe.sqlite -e XDG_CONFIG_HOME=$S -e XDG_DATA_HOME=$S/data arbe-runner -c 'node bin.js server run --no-runner'; sleep 6
  IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' arbe-scratch-house); sudo -n iptables -t nat -A OUTPUT -d $IP -p tcp --dport 27400 -j DNAT --to-destination 10.255.255.254:27400
  K=$(docker exec arbe-scratch-house curl -s -XPOST localhost:27400/api/runners -H 'content-type: application/json' -d '{"name":"boxy"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).key')
  docker run --rm --network none --entrypoint settle -v arbe-runner-boxy:$HOME $A arbe-runner   # a fresh volume is root's until settled
  docker run --rm --entrypoint sh -u $(id -u) -e HOME=$HOME -v arbe-runner-boxy:$HOME arbe-runner -c 'mkdir -p ~/.pi/agent && echo "{\"fake\":1}" > ~/.pi/agent/auth.json'   # passes the login check
  ARBE_KEY=$K XDG_CONFIG_HOME=$S/rcfg XDG_DATA_HOME=$S/rcfg timeout 90 node bin.js runner --docker --server http://$IP:27400 --name boxy --dir $S/proj
  ```
  Clean up with `docker rm -f arbe-scratch-house; docker volume rm arbe-runner-boxy`, the same `iptables` line with `-D` for `-A`, and `rm -rf $S`.
- A change to how any runner connects or keeps its keys also runs one name on two houses, with a fresh explicit key, then a switch, then the saved one; each `up` must print `Connected to … as twin.`:
  ```sh
  S=$(realpath ..)/<your-name>-twin; for p in 27410 27420; do mkdir -p $S/h$p; PORT=$p DB_PATH=$S/h$p/arbe.sqlite XDG_CONFIG_HOME=$S/h$p XDG_DATA_HOME=$S/h$p env -u SERVE_PORT -u MODULES node bin.js server run --no-runner > $S/h$p/log 2>&1 & done; sleep 5
  key() { curl -s -XPOST localhost:$1/api/runners -H 'content-type: application/json' -d '{"name":"twin"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).key'; }
  up() { XDG_CONFIG_HOME=$S/rcfg XDG_DATA_HOME=$S/rcfg timeout 20 node bin.js runner --name twin "$@" 2>&1 | grep -m1 .; }
  ARBE_KEY=$(key 27410) up --server http://127.0.0.1:27410 --dir $S; ARBE_KEY=$(key 27420) up --server http://127.0.0.1:27420; up
  ```
  Then stop both houses by the pids on their ports, and `rm -rf $S`.
- A model sign-in needs a human, and it's the only step left to Oskar: hand him the exact line, `arbe runner --docker --name <name> --login`, then `pi` and `/login`, and wait for him.
- A change to the box's home also runs those checks on a copy of a real runner's volume (`cp -a` between two mounts), with `--network none` for the four model CLIs so a token refresh can't rotate the real volume's login away.
- Done: `docker volume rm arbe-runner-scratch`.
