# Optional modules

Some tools are not installed with Clanker. `clanker_inspect` target `modules` or `~/.clanker/clanker-ctl module list` shows which exist, what each is for and whether it is on.

- When one would clearly make the result better, ask for it: MCP `clanker_module_install` or `~/.clanker/clanker-ctl module install <id> --reason "<one short sentence for the user>"`. The user gets a card in this chat and decides, or it installs at once if their permission mode allows that.
- `on`: read the guide named in `readFirst`, then go on with the task.
- `waiting` or `installing`: call again, or go on with other work and end your turn. You get a message when it is installed.
- `declined`: go on without it, say what that leaves unchecked, and do not ask again in this turn.
- `failed`: tell the user what the message says. They can try again on the card.
- `alsoNeeds` names a program the module uses. Ask the user before you install that one.
- Do not ask for a module only to look at a model: 3D viewing is built in.
