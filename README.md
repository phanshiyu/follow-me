<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/lockup-dark.svg">
    <img src="assets/logo/lockup-light.svg" alt="follow-me" width="360">
  </picture>
</h1>

<p align="center"><strong>Your agent wrote it. You get the last word.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@shiyuphan/follow-me"><img src="https://img.shields.io/npm/v/@shiyuphan/follow-me" alt="npm version"></a>
  <a href="https://github.com/phanshiyu/follow-me/actions/workflows/ci.yml"><img src="https://github.com/phanshiyu/follow-me/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
</p>

follow-me is the last place to make agent-written code yours before it goes into your repo. Your coding agent sorts the branch into commits that read in order, you go through them in a page on your own machine, and the agent answers your questions and makes the changes you ask for.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/review-dark.png">
  <img src="assets/screenshots/review-light.png" alt="The review page. A list of commits on the left, one commit's code in the middle, and two notes in the margin: a flag the agent has picked up, and a question it has answered.">
</picture>

## Start

```sh
npm i -g @shiyuphan/follow-me
```

You need Node 24 or newer and git. Then, on the branch you want to read, tell your agent:

> Run `follow-me` and review this branch with me.

The first run copies a skill into the agents it finds, such as Claude Code, Codex CLI, OpenCode, Cursor, Gemini CLI and GitHub Copilot CLI. After that, "review this with follow-me" is enough. [Notes for each agent](docs/harnesses.md).

## What it's like

- The page opens in about a second, and the checks run behind it.
- The change comes first, then the steps it calls, then the details. Every commit says why.
- Pick a line and **Ask** or **Flag**. Your note sits in the margin and the answer appears under it.
- In Claude Code the agent listens by itself. Comment and it answers, even while another agent works on a fix, and the thread says "Picked up". Other agents keep checking the page until you submit.
- Ask for a change and it shows on the page as the agent saves it, inside the commit it belongs to. Nothing is committed yet.
- Press **Commit** when you're ready. Your branch gets one new commit, and `<branch>-split` gets the commits exactly as you read them. Then carry on: the page shows only what is new.
- The agent draws where a picture helps, and runs your tests so you can see which new lines never ran.
- Submit, and you get a short report. Your agent can post it to the merge request or pull request once you say yes.

## What it never does

follow-me never edits your files, and changes your branch only when you press Commit: one commit, made through your own commit hooks, holding what the page showed. It keeps its notes in `.follow-me/`, which git ignores. The tidy commits go on a new `<branch>-split`, whose final tree must match yours, hash for hash.

It calls no model and holds no token. Your agent does the thinking, and `gh` or `glab` do the posting. The page is served to your own machine only.

## Someone else's branch

The same page works as a code review: a reading order, your comments in the margin, and a report for the author. It writes no branch.

follow-me treats that branch as untrusted. It follows no links out of the repository, takes no state from a `.follow-me/` folder the branch committed, runs none of the branch's code and doesn't ask your agent to run its tests. Your agent might still run something, though, and a branch can carry agent instructions of its own. If you don't trust the branch, tell your agent not to run anything, and check the agent settings it adds. [More on this](SECURITY.md#reviewing-someone-elses-branch).

## More

- [Manual](docs/manual.md): the commands, the keys and how the split works
- [Design](docs/DESIGN.md)
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md)

The idea of splitting your own changes comes from [spark-joy](https://github.com/Dansyuqri/spark-joy). Built with [pstack](https://github.com/alexanderop/pstack). MIT licensed. The page is built from other people's code and fonts, whose licences are in [the package's third-party notices](https://unpkg.com/@shiyuphan/follow-me/THIRD-PARTY-NOTICES.txt).
