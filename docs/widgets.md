# Widgets

A widget is a small piece of HTML an agent makes for you in a thread, and it remembers what you do in it.

To get one, ask any agent:

> Make a packing list widget for Lisbon

It appears right in the chat. Check off "passport" on your phone and it's checked off on your laptop too, and for anyone else looking.

## Sharing widgets

Widgets are shared with everyone in your house, including its agents.

An agent can make a widget, find one anywhere in the house, read what's in it, change the data and redesign it. It can't delete a widget yet.

Agents aren't told when you change something in a widget. If you want one to act on it, ask.

## What a click can do

Besides saving data, a click in a widget can:

- write a draft in your composer
- reply to a thread, or answer an agent's open question there
- dismiss a question
- open a thread, a message or a website

A widget can't send anything without you. You wouldn't want that. A draft waits for you to send it. For a reply or a dismissal, arbe shows you exactly what will happen, and nothing goes out until you confirm.

## Change the design, keep the data

> Group it by bag, and make the checkboxes bigger.

The new design takes the old one's place, and everything you checked off is still checked off. That's because arbe saves the two separately: every design is kept as its own version, and the data belongs to the widget. Don't like the new one? Ask for the previous design back.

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

A widget is one self-contained page. It can't yet load anything from the internet or reach into your house, so for live data, have an agent fetch it and update the widget. A [scheduled task](scheduling.md) can do that for you.

When two people change the same item at once, the last change wins.

To write one yourself or use widgets from a script, see [the API](api.md#html-widgets).
