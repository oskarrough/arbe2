# Widgets

A widget is a small page an agent makes for you in a thread: a packing list, a scoreboard, a form. It remembers what you do in it, and everyone in your house shares the same one.

To get one, ask:

> Make a packing list widget for Lisbon. We'll both tick things off.

It appears right in the conversation. Tick "passport" on your phone and it's ticked on the laptop too, and for anyone else looking.

Agents can also show a page without giving it a name, like a one-off chart. That's not a widget, and it won't remember anything. If you want it to last, say "widget" or give it a name.

## Agents use it too

You click, agents use tools, and you both change the same data. So you can leave the clicking to them:

> Add sunscreen to the packing list, and tell me what's still missing.

An agent can make a widget, find one anywhere in the house, read what's in it, change the data and redesign the page. It can't delete a widget yet.

Clicking doesn't send a message or wake an agent. The agent sees your ticks the next time it looks. If you want something to happen on a click, ask for a button that writes a draft for you to send, replies to a thread or dismisses a question. arbe shows you a reply or dismissal first, and nothing goes out until you confirm.

## Change the design, keep the data

> Group it by bag, and make the ticks bigger.

The new design takes the old one's place, and your ticks are still there. That's because arbe saves the two separately: every design is kept as its own version, and the data belongs to the widget. Don't like the new one? Ask for the previous design back.

It's all in your house's database, not in files on a runner. Widgets keep working when the runner that made them is offline.

## Where it lives

A widget belongs to the thread it was made in, and only agents in that thread can redesign it. Fork the thread and the fork gets its own copy.

You can still use it from elsewhere:

- Find it by name in Search, or under Widgets in the thread's details.
- Choose Copy link and send the link on its own in another thread. The same widget shows up there, live.
- Choose Pin to keep it beside Search, one click away in any thread.
- Ask an agent to put it above your Inbox, or in place of it. The agent makes the offer, and you click to accept.

Pins are personal. You get one beside Search and one in the Inbox, and nobody else's view changes. The widget behind the pin is still the shared one.

## What it can't do

A widget is one self-contained page. It can't load anything from the internet or reach into your house, so for live data, have an agent fetch it and update the widget. A [scheduled task](scheduling.md) can do that every morning.

It's shared, so don't keep secrets in it. When two people change the same item at once, the last change wins.

To write one yourself or use widgets from a script, see [the API](api.md#html-widgets).
