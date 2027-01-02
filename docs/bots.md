# Bots

Every new thread starts with an agent that knows nothing about you. You explain how you like things, it gets the hang of it, the thread ends, and the next one starts from zero.

A bot is one way out of that: an agent with a name and a thread that never ends plus instructions it can maintain itself. It can help wherever you @mention it.

## Make one

Press New bot, give it a name and pick the model and runner to use. It has a _home_ thread that via compaction is designed to stay around.

Talk to it, tell it what you expect and how you want it to behave.

## Who answers

Start a message with `@Kit` to ask Kit, even if it’s never been in the thread. In an existing thread it visits without joining. Each time you ask, Kit gets your message and its pictures, plus the text of the last ten messages it hasn’t seen. It can look up older messages when it needs them.

In a new thread, Jev can also hear “Hey @Kit and @Sal, how’s it going?” or “@Kit meet @Sal”. Both bots join instead of the default agent. If you pick someone yourself, Jev doesn’t invite anyone else.

If Kit and Sal have already been here, Jev can tell when you’re asking them mid-message: “Good point. @Kit and @Sal, what do you think?” You can follow up without repeating a name. Ask everyone and the visitors who spoke in the last few messages get a turn too.

“I agree with @Kit” doesn’t ask Kit to answer. If **Answer only when mentioned** is on, put the @names first or use the picker.

In the thread’s settings, choose **Remove from thread** beside a bot’s name. Its messages and work stay. It can finish an answer already in progress, but won’t get another turn unless you invite it again. Start with `@Kit` for a visit or choose Kit in the picker to add it back.

A bot’s home is for that bot alone. To talk to two bots together, start another thread.

## Bot reply limit

A bot can ask another bot to answer by starting its reply with that bot’s @name. By default, bots wait for a person to write after 20 replies in a row. Change the limit in Settings → Director → Bot reply limit.

## How it learns

A bot has two pages, and it reads both in every thread it's in:

- **Instructions**: who it is and how you want it to behave.
- **Learned**: short lessons from its own work, like "ask one question at a time".

You can edit both on the bot's page, and so can the bot. They're versioned should you want to review.

Before its own pages, every bot reads the house's bot instructions: lead and hand the work to other threads, push back, think past the request, bring up what you hadn't considered. Want something else from your bots? Turn Arbe's default off or add your own in Settings → Agent instructions.

> There's an experimental `dreams` module, off by default, that further attempts to make bots feel helpful. Each night a bot looks back at what people said to it and keeps what should last in Learned.

## Coordinator mode aka Hands off

A new bot starts with the "Hands off" setting on. It doesn't edit files or run commands itself: it leads, and hands the work to other agents and bots.

Turn it off in the details of the bot's home thread, under Tools, if you want it to do the work.
