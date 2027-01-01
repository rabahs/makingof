# The terminal replay

Every chapter that ran commands can be replayed as a terminal, with the
commands captioned in plain English. The replay is a reconstruction and says
so; this page says exactly which parts are real.

## Replaying the terminal

Every playback chapter that ran commands carries a **Replay the terminal**
panel: the commands type themselves out, the output lands, and the next one
starts.

It is a reconstruction, and the panel says so in its header. Be clear about
which half is which:

| Real | Invented |
|---|---|
| The command text | The pace of the keystrokes |
| The output it produced | |
| How long it actually took | |

Existing tools (asciinema, VHS, Terminalizer) replay a *recording*, and we have
none: the model never typed anything, it called a tool. But 485 of the 495
commands in one real session carry a true duration, so the waits are honest
even though the typing is not. A command that really took four minutes is
capped at 2.5 seconds of waiting and labelled `[ran for 4m 36s]`, rather than
silently pretending it was fast.

```bash
makingof cast <id>
