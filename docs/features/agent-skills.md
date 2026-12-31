# Skills for agents

An agent in a project that uses `asm` gets skills for the data of `asm`. The tool contains them as an [`apm`](https://github.com/microsoft/apm) package, so the skills and the tool have the same version.

## Behavior

- The package is the folder `packages/asm` of the tool. It has these skills:

  | Skill | Work |
  | --- | --- |
  | `asm-conversations` | Finds and reads an earlier conversation |
  | `asm-set-up-squad` | Creates, starts, changes and repairs a squad |
  | `asm-assign-tickets` | Plans a feature with a registry template, and selects the member of a squad for each ticket |
  | `asm-conditions` | Selects the conditions that prove the result of a ticket, by its type |
  | `asm-review-feature` | Reviews a feature or a design. Approves it, or creates the new work |
  | `asm-help-developer` | Answers a ticket "Help with" of an agent that stopped, or changes the plan of the architecture |

- The skill `asm-conditions` has the conditions for each type of ticket of a [squad board](squad-board.md). It tells the agent to give its own conditions a clear title. A person can then read them on the board. The skills `asm-assign-tickets` and `asm-review-feature` use it too. The [worker](worker.md#conditions-and-actions-of-a-ticket) checks the conditions.
- The package has no instruction that is always active. Each skill says when to use it, so an agent without a squad reads only its description.
- The skill `asm-conversations` finds an earlier conversation in the [conversation index](conversations.md) by its ticket, its subject or its documents. It then shows the text of the conversation.
- The script of the skill prints the texts of the person and of the agent, and one line for each tool call. It does not print the results of the tools.
- The line of a sub-agent has the id of its conversation. The script can read this conversation too.
- The script needs `opencode` in `PATH`. It works only on the computer that ran the session. For a different id, it stops with exit code 1.
- `asm apm install` installs the skills in the project of the current folder. It needs `apm` in `PATH`. After each upgrade of `asm`, run it again.
- `--target claude,opencode` names the harnesses. The command adds them to the `targets` in `apm.yml`. Without targets, it uses the harnesses that `apm` finds. If there is none, it stops.
- The file `apm.yml` records the path of the package in the installed `asm`. The path starts with `./` when the project contains `asm`, and with `~/` when `asm` is below the home folder. In other cases it is absolute.
- When `asm` has a new folder, the command replaces the old path. A person with `asm` in a different folder than a colleague thus changes `apm.yml`.
- The command first tries the install in an empty folder. If the trial fails, the project does not change.
- An `asm` in a temporary cache, for example the cache of `npx`, does not install its skills.
- `asm apm uninstall` removes the skills and the entry in `apm.yml`.
- All ready-made session types have `apm_commands: [asm apm install]`. The skills are then in the session, and the project does not change. `product-manager` and `technical-product-manager` also run `lpm apm install --type pm`, when the project has a board and the computer has `lpm`. A copy that a project made earlier does not have this line.

## Code

- `src/application/skill-package.ts`, `SkillPackage`: the steps of `asm apm install` and `asm apm uninstall`.
- `src/infrastructure/apm.ts`, `Apm`: runs the program `apm`.
- `src/infrastructure/apm-manifest.ts`, `ApmManifest`: reads `apm.yml` and changes its targets.
- `packages/asm/apm.yml`: the package.
- `packages/asm/.apm/skills/asm-conversations/SKILL.md`: the skill.
- `packages/asm/.apm/skills/asm-conversations/scripts/read-conversation.mjs`: prints a conversation.
- `packages/asm/.apm/skills/asm-set-up-squad`, `asm-assign-tickets`, `asm-conditions`, `asm-review-feature` and `asm-help-developer`: the skills for a squad.
- Tests: `test/asm-package.test.ts`, `test/skill-package.test.ts`

## Rules

- Do not move the folder `packages/asm`. The file `apm.yml` of a project records its path.
- Try the install before the first change. `apm` refuses two packages with the same name, so the command must remove the old one first.
- Write the targets in `apm.yml`. Without them, the next `apm install` removes the files of a harness that the file does not name.
- Start the name of each skill with `asm-`. All packages of a project share one folder for their skills.
- Use `--standalone` in each `opencode session` command. Without it, OpenCode starts a service that continues in the background.
- When a command of `asm`, a ready-made session type or the ticket "Help with" changes, change the squad skills in the same commit. A test compares only the names of the commands.
- Do not give a package of `lpm` to a type that works in a worker, for example `supervisor`. Its instructions tell the agent to close its ticket, so the ticket would close before the guardrails run.
- When the files of the index change, change the skill in the same commit.

## Related

- [Conversation index](conversations.md): the data that the skill reads.
- [Squads](squads.md): the agents that use the squad skills.
- [Agent sessions](agent-sessions.md): the keys `apm` and `apm_commands`.
