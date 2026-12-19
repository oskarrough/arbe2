# Writing a module

A module is one JavaScript file in [modules/](../modules). There's no build step: add the file, restart, and it's in Settings → Manage modules.

The easy way is to not write it yourself. Point your agent at arbe's code and say what you want:

> Add a module that posts our weekly commit count in this thread every Friday.

[modules/README.md](../modules/README.md) is what your agent should read first. It says what to reuse before building anything new: scheduled tasks rather than timers, the house's events rather than polling, `send` for talking to agents.
