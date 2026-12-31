# Scheduling

An agent only works when someone writes to it. So anything that should happen every morning at eight, or the moment the build breaks, needs someone to ask.

A _scheduled task_ in arbe asks for you: it brings instructions into a thread later, on a time or an event.

To schedule one, tell any agent what to do and when:

> Every morning at eight, tell me what landed yesterday.

The agent sets it up. When the time comes, the instructions arrive in the thread as a message and it answers as it would any other.

Rather click your way through? New task, under Scheduled at the foot of the thread list, does the same. That list is also where you pause, edit or cancel one.

## When

Between times, events in your house and webhooks from outside, there's really not much you can't schedule.

- Once: in two hours, Friday at 16:00.
- Again and again: every ten minutes, weekdays at 09:00.
- When something happens in your house: someone posts a message, a thread fails, an agent answers, your laptop comes online.
- When something happens outside: a GitHub push, a failed CI run, a POST from any service. That's the `hooks` module, off by default.

To follow a question, listen for `asked`, `question-answered`, `question-dismissed` or `question-withdrawn`. Each event names the original question in `input.event.entry`, even when it closes without an answer.

Tasks also survive restarts. One due while the server was down runs once on start.

## Scriptable, too

A task can run a script first, with no model involved. The agent is only asked when the script says so.

So a check that runs every ten minutes costs no model turn until there's something to say. Again, agents can help you:

> Check livescores every ten minutes, but only tell me when there's a new goal.

To filter [new messages](api.md#following-along) without polling, ask an agent to set a task like this, or send it to `POST /api/schedule`. Here an agent in thread 7 hears only about posts by Sam in thread 3:

```json
{
	"thread": 7,
	"instructions": "Summarise Sam’s post here.",
	"when": { "event": "message", "thread": 3 },
	"until": "1h",
	"script": "if (input.event.entry.author === 'Sam') post(input.event.entry.opening)"
}
```

Replace `thread` inside `when` with `under` to include child threads, or omit both to listen across the house (requires a script). The task ignores its own posts and answers. It runs once unless you give `until` or `count`. Quiet runs count too. It can queue 50 events; any more arriving while the queue is full are dropped.
