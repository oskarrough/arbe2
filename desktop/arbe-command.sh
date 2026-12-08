#!/bin/sh
own="${XDG_DATA_HOME:-$HOME/.local/share}/arbe-desktop"
entry="$own/arbe/bin.js"
if [ ! -f "$entry" ]; then
	echo 'This command needs the house set up by the Arbe app. Open Arbe and let it set up its own house, then try again.' >&2
	exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0] >= 24' 2> /dev/null)" = true ]; then
	exec node "$entry" "$@"
fi
if [ -x "$own/node/bin/node" ]; then
	exec "$own/node/bin/node" "$entry" "$@"
fi
echo 'The arbe command needs Node 24 or newer on your PATH.' >&2
exit 1
