# Worktrees

A person creates a git worktree that is ready for an agent. Several agents can then work on one repository at the same time, each in its own folder and branch.

## Behavior

- `asm worktree new <name>` creates a worktree and a branch with the same name, and prints the path. If the branch exists, the worktree uses it.
- `--worktree <name>` starts a session or a worker in that worktree. The tool creates it if it does not exist.
- `--no-link` creates an independent environment. It links nothing, copies nothing, and also runs the `install` commands.
- If a command fails, the tool deletes the new worktree and its new branch.
- The tool does not delete a worktree after use. Run `git worktree remove <path>` when you do not need it.

```yaml
# .asm/config.yml
worktree:
  folder: ../my-worktrees     # the default is <repository>-worktrees, next to the repository or the submodule
  link: [node_modules, .venv] # the worktree uses the folder of the project
  copy: [.env]                # the worktree gets its own copy
  run: []                     # commands for each new worktree
  install: [npm ci]           # commands only for --no-link
```

## Code

- `src/application/worktree.ts`, `createWorktree`, `findWorktree`, `workspaceFolder`: git operations, links and copies.
- `src/infrastructure/repository.ts`, `Repository.mainCheckout`: the main checkout. Do not use the first path of `git worktree list` for it, because git prints a folder in `.git/modules` for a submodule.
- `src/entry/cli.ts`, `findFolders`: selects the folder of the settings and the folder of the agent.
- Tests: `test/worktree.test.ts`

## Rules

- Put installation commands in `install`, not in `run`. With a link, `npm ci` in the worktree deletes the packages of the project.
- An agent that changes a linked folder changes the folder of the project too.
- The settings come from the folder where the command runs. If git ignores them, a session in a worktree uses the settings of the main worktree.
- In that case, the worker does not protect these settings, because they are outside the folder of the agent. Let git track `.asm/`.
- The provider of a worker runs in the main worktree.
- Do not write `lpm worktree link` in `run`. It fails when git tracks the board and when the main worktree has no board. The agent gets its board from `LPM_BOARD_PATH`.
- The tool adds a linked path to `.git/info/exclude` when no other rule ignores it. Without this, a worker would commit the link.

## Related

- [Worker](worker.md): a worker does not start in a folder with uncommitted changes. A worktree solves this.
