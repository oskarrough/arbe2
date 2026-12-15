# Inbox

When you have many agents, bots and threads across multiple devices and machines, things quickly become a mess. It's close to impossible to follow, and humans tend to lose strength and just 'ok' any AI suggestion. The inbox module in arbe is a work-in-progress UI to try and help solve parts of this challenge.

Today it has two parts:

- A mechanism for agents to tell you when they really need you. They can send questions to your global inbox (via a new `ask_person` tool).
- A central place in the client that surfaces what needs your attention.

This isn't done or solved yet, but it's a start!

When an agent needs something only you can give, a decision or a login, it leaves a question in your inbox and carries on with what it can. Answer in the Inbox or right in the thread. From your phone, if you like.
