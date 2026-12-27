# Feature map

What the app can do. Open a feature for its behavior and its code.

- [Agent sessions](agent-sessions.md): start OpenCode on a project with only the assets of a session type. Also called: session new, session list, isolation, agent package, apm, board, overrides, sub-agent model, cheap model, delegate, plugin, hook, flavor, variant, python, csharp, game-dev.
- [Conversation index](conversations.md): find an earlier conversation of the project by its title, synopsis, issues or documents. Also called: conversation id, session id, link to a ticket, issue id, history, memory, synopsis, synopsis_model, documents read, documents changed.
- [Skills for agents](agent-skills.md): give an agent the skills of `asm`, to look up an earlier conversation or to work in a squad. Also called: `asm apm install`, apm package, bundle, lookup skill, squad skills, agent-orchestrator, asm-conversations, read a conversation.
- [Project setup](project-setup.md): add ready-made session types, guardrails, worker files or a full squad to a project. Also called: templates, worker new, squad new, session add, init, wizard, interactive, python-developer, unity-developer, bug-fixer, troubleshooting, technical-product-manager, grill-me, test command.
- [Guardrails](guardrails.md): keep the agent at work until checks pass, and restore protected files. Also called: hooks, checks, block, stop hook, lint, protected files, coverage, progressive tests, python-tests, csharp-tests, guardrail options, guardrail parameters, testmon, csproj, cdec, duplicate code, guardrail dependencies, guardrail packages, pip, pyproject.toml, dependency group, install, prune, guardrail index, list of guardrails.
- [Worker](worker.md): do the tickets and reviews of a queue with no person present, commit the work, and escalate the tickets that fail. Also called: loop, asm run, daemon, lpm provider, escalation, support ticket, ask for help, review, pull request, push, limit, budget, max_cost, max_turns.
- [Squads](squads.md): define the agents of a team in one file, and start them all with one command. Also called: squad file, squad up, compose, docker-compose, team, roles, identity, roster, routing, several agents.
- [Model aliases](model-aliases.md): give names to models in one file, and change the model of many session types in one place. Also called: models.yml, model map, alias, high intelligence, cheap model, compare models, swap model.
- [Model accounts](model-accounts.md): connect the accounts of the models when an agent starts. Also called: login, auth, credentials, API key, subscription, OpenCode account, Claude account, provider, missing account.
- [Worktrees](worktrees.md): create a git worktree that is ready for an agent, and work in it. Also called: worktree new, parallel agents, symlink, no-link.
- [Session statistics](statistics.md): see the cost, the tokens and the failures of each session type and model. Also called: stats, records, metrics, log, usage.
