# Quick start: plan a product with Claude Fable 5.2

This guide starts a session that questions your idea, writes a PRD (product requirements document) and drafts the architecture with you. The agent writes no code. At the end, your project has these documents:

| Step | Document |
| --- | --- |
| [Refine the idea](#3-refine-the-idea) | `GLOSSARY.md`, and `docs/adr` for the decisions |
| [Write the PRD](#4-write-the-prd) | `docs/product/prd.md` |
| [Draft the architecture](#5-draft-the-architecture) | `docs/architecture/overview.md` |

> **Tested:** steps 1 and 2, with the real skills and a scripted model. The test also checked which files the agent can write.
>
> **Not tested:** the conversation with the real Claude Fable 5.2.

## Before you start

- Install `asm` and `apm`. See [Install the tools](squad-quick-start.md#1-install-the-tools).
- You need an Anthropic account with credit. The first start asks for its API key, and tells you where to create one.
- Set a spending limit in the [Claude Console](https://platform.claude.com). Each message of the session costs API money, and `asm` has no cost limit for a session that you start yourself.

To use a Claude subscription in place of an API key, see [Use a subscription](#use-a-subscription).

## 1. Create the session type

1. Go to the folder of your project. An empty folder is sufficient for a new product.
2. Copy the ready-made session type for product work:

   ```sh
   asm session add technical-product-manager
   ```

3. Create the file `.asm/models.yml`. It names one model for the conversation, and a cheaper one that searches in files:

   ```yaml
   planning: anthropic/claude-fable-5-2#high
   search: anthropic/claude-haiku-5-5
   ```

4. Open `.asm/session_types/technical-product-manager.session.yml`. Replace the lines from `model` to `explore` with these lines. The line `effort` goes away, because the alias contains the effort:

   ```yaml
   model: planning
   opencode:
     agents:
       explore: { model: search }
   ```

5. Add this line to `.asm/config.yml`. If the file does not exist, create it. A model writes a short synopsis of the conversation, and without this line, Fable does it at a higher cost:

   ```yaml
   synopsis_model: search
   ```

6. Open the session type again, and add this line to `instructions`, with the same indentation as the other lines:

   ```yaml
     For a PRD, load the skill prd-development. Write it to docs/product/prd.md.
   ```

7. Check the files:

   ```sh
   asm session list
   ```

**Check:** the list contains `technical-product-manager`, and there is no error.

## 2. Start the session

```sh
asm session new technical-product-manager
```

The first start asks for your API key, and shows the address where you create one. Paste the key, and the session opens. If you cancel the login, the command asks if you want to try again. The next starts do not ask for the key.

OpenCode accepts a wrong key, and the model then refuses it in the session. To replace the key, end the session and run `asm login anthropic`.

**Do not set the variable `ANTHROPIC_API_KEY`.** Claude Code uses this variable before your Claude subscription, so your other work with Claude Code can cost API money.

**Protect the key.** OpenCode stores it in `~/.local/share/opencode/opencode.db`, for all your projects. The key is not encrypted. Only your user account can open the file, but each program that you start can read it, and an agent with shell access can too. Use a separate key for `asm`, so that you can delete it in the Console without an effect on other tools.

**Check:** OpenCode opens and shows the model Fable.

The agent can read your full project. Its edit tools can change only `docs` and the glossary. The agent can also run shell commands, so look at `git status` before you commit.

## 3. Refine the idea

Copy this message, and replace the text in brackets:

```text
I want to refine an idea before I write requirements.

The idea: [what you want to build, in 2 to 5 sentences]
For whom: [the people who have the problem]
Why now: [what is wrong today]
What I know already: [limits, dates, budget, technology, or "nothing"]

Question this idea. Look for wrong assumptions, and for a smaller product that solves the problem.
Do not write a document yet.
```

The agent asks numbered questions in rounds, and recommends an answer for each one. Answer in one message, for example:

```text
Q1 yes. Q2 no: only teams, not single persons. Q3 I do not know. How can we find out?
```

- **Say that you do not know.** An open question in the PRD is better than an invented answer.
- **Ask for the opposite.** For example: "Give me the three best reasons not to build this."
- **Stop when the questions have no effect** on what you would build first.

Then save the result:

```text
Summarize our decisions, our assumptions and the open questions. When I agree, write the terms to GLOSSARY.md
and each important decision to docs/adr.
```

## 4. Write the PRD

Stay in the same session, and write:

```text
Write the PRD from our decisions. First show me the outline, and the sections for which you do not have facts.
Give each requirement an ID and acceptance criteria that are true or false.
Include what is out of scope, the measure of success and the open questions.
```

The agent shows the content first, and writes `docs/product/prd.md` after you agree.

Read the PRD, then ask for a review:

```text
Review docs/product/prd.md as a person who did not take part in our conversation.
List each contradiction, each requirement that nobody can test, and each number without a source.
```

**Check:** you can say for each requirement how a person tests it.

Commit the documents. The next session starts from them:

```sh
git add GLOSSARY.md docs
git commit -m "Add the product requirements"
```

In a new folder, run `git init` first.

## 5. Draft the architecture

End the session, and start a new one with the command of step 2. A new session does not remember the conversation. It reads the documents, and this shows you if they are complete.

If a document does not give the reason of a decision, the agent can look it up. Write: "Look up our earlier conversations. Why did we decide this?" The agent has a skill for the [conversation index](../features/conversations.md). Then add the reason to the document.

```text
Read docs/product/prd.md, GLOSSARY.md and docs/adr. Draft the architecture for the first version.

Compare at least two options, and recommend one. For each option, give the modules, their interfaces, the data,
the risks, and the requirements that are difficult to satisfy.
Ask me for each decision that the PRD does not contain.
```

When you agree with one option, write:

```text
Write the architecture to docs/architecture/overview.md. For each module, name the requirements that it satisfies.
Write each decision to docs/adr, with the options that we refused and the reasons.
Then list each requirement of the PRD that no module satisfies.
```

**Check:** the last list is empty, or you know why each requirement is in it. Commit the documents.

If the architecture shows that a requirement is wrong, change the PRD first.

## 6. Continue

| To do this | Write or run |
| --- | --- |
| Test the largest risk first | "Which assumption can stop this product? Describe the smallest experiment that tests it." |
| Divide the PRD into stories | "Write the user stories for the first version to `docs/product/stories.md`. Name the requirement of each story." |
| Put the stories on a light-plan board | "Create a ticket on the board for each story in `docs/product/stories.md`. Add the conditions that prove its result." This needs `lpm` and a board in the project. Then read the conditions on the board |
| Compare Fable with a different model | Change `planning` in `.asm/models.yml`, for example to `claude-agent/opus#high`. This model uses your Claude subscription and needs [Claude Code](https://claude.com/claude-code). Then start a new session, and compare the documents and the tokens in `asm stats`. A subscription reports no cost |
| Build the product | Continue with the [quick start for squads](squad-quick-start.md#3-create-a-squad) |

`asm stats` shows the cost of the sessions that ended, without the cost of the synopses. To decrease the cost, end a session after each step and start a new one that reads the documents.

## Use a subscription

If your Claude subscription includes Fable, write these lines in `.asm/models.yml`. All other steps stay the same:

```yaml
planning: claude-agent/fable#high
search: claude-agent/haiku
```

You also need [Claude Code](https://claude.com/claude-code). `claude-agent/fable` is the newest Fable that your Claude Code knows. In December 2026, this is Claude Fable 5.2. A subscription reports no cost, so compare the tokens in `asm stats`.

## Solve problems

| Problem | Solution |
| --- | --- |
| `"planning" is not an alias` | The file must be `.asm/models.yml`, in the same `.asm` folder as the session type |
| `does not offer the model` | Your account does not have this model, or it has no credit. Look at your account in the Console |
| The agent writes a document too early | Write: "Stop. Ask your questions first." |
| The agent asks too many questions | Write: "Accept your recommendations for the small decisions. Ask me only what changes the scope, the cost or the risk." |
| The answers become worse in a long session | Ask for a summary in `docs`, then start a new session that reads it |
