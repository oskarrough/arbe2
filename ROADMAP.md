# Roadmap

## Module secrets

How can you spot a missing secret before a feature silently fails? One option is to show “set” or “missing” next to each secret a module needs, never its value. Letting the owner set secrets there could come later.

> Secrets work pretty great in bb, t3 and grokbot already. There's a custom UI where agents can prompt the user to enter a secret under some value, user enters it, it's stored encrypted (maybe not?) somewhere and everyone is happy.

## Inbox bot

How can the Inbox bot point out that two threads depend on the same decision without repeating a question already waiting for your answer? Proposed default: ask existing threads for facts, but don’t delegate or start work.
