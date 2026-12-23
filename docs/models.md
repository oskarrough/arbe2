# Models

With arbe you bring your own subscriptions like Claude, OpenAI or Antigravity, or an API key.

It talks to them through [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent), which comes with arbe. Anything pi can log in to, arbe can use.

## Log in

Two ways:

a) sign your `pi` into whatever you want
b) sign in to providers via the model picker inside arbe (it passes it to pi)

No `pi` command? `npm install -g @earendil-works/pi-coding-agent` gets you one.

## Claude subscription

Pi needs an extension to use Claude Pro or Max subscriptions.

```sh
npm install -g @anthropic-ai/claude-code
claude auth login
pi install https://github.com/oskarrough/pi-claude-code
```

Then pick a Claude Code model in the model picker.

The extension borrows Claude Code's login and models, nothing else: the agent still runs in Pi's loop with Pi's and arbe's tools. Claude Code's own settings, Code Mode included, don't reach it; Pi's `codemode` tool is the one it gets.

Anthropic may change how this kind of use is billed. The extension's README says where that stands.

## ChatGPT

Open pi, run /login and choose `openai-codex`.

## Antigravity

Antigravity goes through its `agy` CLI, with the [pi-antigravity-bridge](https://www.npmjs.com/package/@estebanforge/pi-antigravity-bridge) extension. Sign in with `agy` first, then:

```sh
pi install npm:@estebanforge/pi-antigravity-bridge
```

## Logins stay on the runner

A login lives on the machine it was made on, where pi keeps it. The server holds nothing. That also means every [runner](runners.md) needs its own, and **Log in to a model** logs in the runner you're picking a model on.

Everyone in your house uses every runner, so they spend its logins too. A subscription works, but it's yours they're spending. Use API keys if you prefer.

## Picking one

An agent is a model, how hard it thinks, and the runner it works on. We can express that as `opus:high@laptop`. Change any of the three whenever you like, even mid-conversation and stuff just works.

Ask “Where can I run Opus?” The agent can use `runners({ model: "opus" })` to find every match on online runners. Each answer is an address it can pass to `send`, like `claude-code/claude-opus-5-5@laptop`.

Use `model: "claude-code/opus"` to search just that provider. Add `name: "laptop"` to search one runner. `runners({})` lists the machines. Use `runners({ name: "laptop", catalog: true })` for the whole model catalog on one machine.
