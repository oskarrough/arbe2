# Running the server

Your house is one program and one file. Not much to look after, but here's where things are.

## Start and stop

```sh
arbe server run    # in this terminal, until Ctrl-C
arbe server start  # in the background
arbe server stop
```

The desktop app does this for you.

## Where things live

- Threads: `~/.local/share/arbe/arbe.sqlite`, with `arbe.log` beside it
- Settings: `~/.config/arbe/arbe.json`
- Secrets, like API keys for modules: `~/.config/arbe/.env`

Same threads whichever folder you start arbe from.

## Back up

```sh
arbe backup ~/arbe-backup
```

Copies threads and settings into that new folder while arbe runs. Keys and `.env` are left out.

To restore, stop the server first. Then delete any `arbe.sqlite-wal`, `-shm` or `-journal` beside the store, copy `arbe.sqlite` and `arbe.json` back to the two places above, and start again.

## Updates

When there's a newer arbe, Update shows up at the foot of the thread list. Press it, or run `arbe update`. Runners follow on their own.

Settings → General says when your house last checked.

## Settings

Most settings have a checkbox in Settings. The file works too, say to turn web search on and `send` off:

```json
{
	"modules": ["+web-search", "-send"]
}
```

## More than one house

One machine can run several houses side by side. See [A house for a team](team.md).
