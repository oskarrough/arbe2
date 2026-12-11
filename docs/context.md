# Context

In arbe all LLM calls run via `pi`, meaning they get a bit of default context from whereever they run:

- any `AGENTS.md` files
- skills and what not you've loaded in pi

## What arbe adds on top

In arbe you interact with "agents" and "bots". Bots are basically named agents with custom instructions.

- All agents/bots share arbe instructions (you can disable, or edit this in settings)
- Bots _CAN_ additionally be given specific instructions
