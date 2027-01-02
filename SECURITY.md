# Security

## Reporting a vulnerability

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue. Fixes go into the latest release only, so update to the newest version of `@shiyuphan/follow-me` to get them.

## Reviewing someone else's branch

People run follow-me on branches that others wrote, so it trusts nothing in the reviewed repository.

- It reads, writes and deletes nothing through a symbolic link inside the repository, which a branch can commit to reach files elsewhere. That covers `.follow-me/` with everything in it, and the skill folders `install --project` and `uninstall --project` use. It stops and names the link. A repository you reach through a link of your own works as before, and so does a linked worktree.
- It takes no state from the repository. follow-me writes `.follow-me/` ignoring itself, so anything git tracks there came from a branch: it could forge a finished review for the agent to act on, hide commits from your review by naming another base, or pick the review server's port. It also refuses one that holds a `.git` entry at any depth: a submodule a branch mounts there stays on disk, tracked by nothing, after you check out another branch. Every command that opens a session refuses such a folder and names the file. To review that branch, check out another one, delete `.follow-me/`, and pass `--branch`.
- Checking out a branch that commits `.follow-me/` can overwrite your own saved reviews: git treats ignored files as disposable and writes the branch's over them without asking. Read someone else's branch with `--branch` from your own checkout, or in a separate worktree.
- A branch can also carry agent skill files, such as `.claude/skills/follow-me/SKILL.md`, which your agent may load in place of the ones you installed. follow-me does not control what an agent loads, so look at a branch's skill and agent settings before you run an agent in it.
- A diagram keeps only its shapes, text and colours, so it can't load or link to anything outside the page.
- follow-me runs no code from the branch, and on someone else's it doesn't ask the agent to run the tests, since that runs the branch's code. It takes a branch for yours when every commit carries your git email, which anyone can write. If you don't trust a branch, pass `--reviewer` and tell your agent to run nothing from it.
- No name from the repository reaches a shell. The temp files `--syntax` gets keep an extension only when it is plain letters, digits, `_`, `+` or `-`. The built-in syntax checkers run from the temp folder. A `--syntax` command of yours runs from the checkout, so what it runs there is your choice.
- A file whose name holds a line break is not read by name, since git would answer with another file. follow-me says which one it refused.
- A tag cannot stand in for a branch. git reads a bare name as a tag first, and a fetch brings tags along, so follow-me reads a name as your branch, then as a remote's branch, and only then as anything else. To name a tag that shares a branch's name, pass `--base tags/<name>`.

## What CI checks

- Every pull request and every push to `main` runs lint, type checks, the build, both test suites and a run of follow-me on its own history. One final check, `ci-ok`, passes only when all of them passed.
- A dependency audit (`npm audit`, moderate severity or worse) fails a pull request only for an advisory its base branch does not already have. That way an advisory on `main` never blocks the pull request that fixes it.
- A second audit packs the package, installs it into an empty folder, and audits what a user would get. The package has no runtime dependencies today (the web page is bundled when it is built), so that tree is empty. The check keeps it that way, or audited if one is added.
- Every entry in `package-lock.json` must be a tarball from `registry.npmjs.org` over https, under the entry's own name and version, with a sha512 hash (`scripts/lock-check.ts`, run before every `npm ci`). Only `package.json` can declare an alias, names and versions must be plain ones that cannot steer the address elsewhere, and a bundled entry counts only inside a package that lists it. `npm audit signatures` then checks the registry's signature and any provenance, on pull requests and in the release build.
- A separate daily audit of `main` (`audit.yml`) keeps one issue open while `main` has an advisory, and closes it when `main` is clean.
- GitHub's code scanning (CodeQL, extended queries), secret scanning with push protection, and Dependabot alerts are on. Dependabot only raises alerts; it opens no pull requests.

## Against a bad release upstream

A hijacked or malicious package version is usually found and pulled within days, so nothing here takes one straight away.

- npm picks no version that has been public for less than seven days, transitive dependencies included (`min-release-age=7` in `.npmrc`). The age applies when npm chooses a version. `npm ci`, and `npm install` of what the lock file already holds, install the locked versions whatever their age.
- npm older than 11.10 ignores that setting, and older than 11.17 cannot make an exception for one package, so `package.json` refuses both (`devEngines`). CI fails on them the same way a contributor's machine does.
- No dependency's install script runs, on a contributor's machine, in CI or in the release build (`ignore-scripts=true`). Only `fsevents` has one in the lock file, and it ships the binary the script would build. The setting also skips `pre` and `post` scripts and `prepublishOnly`; releases run their gates as their own workflow steps.
- Browsers are downloaded only by asking: the UI tests drive the installed Chrome, and `npx playwright install chromium` fetches Playwright's own build.

A change to the libraries the web page bundles, or to anything they pull in, gets a comment on its pull request (`scripts/deps-report.ts`; a fork's shows it in the job summary instead): what was added, removed or updated, who published it, new maintainers and new publishers. A package installed under another name is looked up and listed under its own. CI fails when a new version has an install script its predecessor lacked, or has lost the provenance its predecessor had, or when the same version now has another address or hash, so Renovate does not merge it. Read the report, and merge by hand only if the change is expected. It also fails when the registry cannot be asked. The job keeps one comment, which it finds by a hidden marker and updates when the change is taken back.

To take a security fix that is younger than seven days by hand, name the one package:

```sh
npm install <name>@<fixed version> --save-dev --save-exact --min-release-age-exclude=<name>   # a direct dependency
npm update <name> --min-release-age-exclude=<name>                                            # a transitive one
```

The exception is that command only. Its own dependencies still wait, and nothing is written to `.npmrc`.

## How dependencies are updated

Renovate opens the pull requests (`renovate.json`). It waits seven days after a release before proposing it. Security fixes are proposed at once, as the lowest version that has the fix, with a `security` label. For those Renovate tells npm to exempt that one package from its own age (`toolSettings.minimumReleaseAgeExcludeSecurityUpdates`). If the fix also needs a dependency younger than seven days, npm refuses it, the pull request shows an artifact error, and someone takes it by hand as above.

- Merge themselves once CI is green: minor and patch updates, pins, action digests, and the weekly lock file refresh. Renovate merges them, not GitHub's auto-merge, because there is no required check on `main` (see the settings below).
- Wait for a person: major updates, and minor updates of anything below version 1.0.
- Updates arrive at the weekend (Singapore time), ahead of Monday's release run. The window is two days long because the free hosted Renovate chooses when it runs, and a short window can pass without a run. No limit on how many pull requests it opens at once or per hour.
- The weekly lock file refresh rebuilds `package-lock.json` under the same `.npmrc`, so transitive packages wait seven days there too. Renovate picks its npm from `devEngines`, which is why that floor matters to it as well.
- Workflows name a Node major (24, 26) rather than an exact version, so runners pick up its security releases without a pull request.
- Vite, Vitest and its browser runner pin each other's exact versions, so they come in one pull request.
- Action versions in the workflows are pinned to a commit, with the version in a comment, so a moved tag cannot change what runs.

## How a release goes out

Releases go to npm from GitHub Actions only, through npm trusted publishing: no npm token is stored anywhere. See `docs/releasing.md`.

- The job that installs and builds has read-only access. The job that pushes the version commit never checks out or runs the repository's code. The job that publishes holds only the npm identity token, checks nothing out, and publishes the tarball the build packed. No job restores or saves a cache.
- A release starts from a pushed `v*` tag, from a Renovate security fix that changed a library the web page bundles, or from the weekly run when such a library changed. A manual start can only release the current head of `main`.
- A test (`test/publish-workflow.test.ts`) reads the workflows and fails if these rules are loosened.

## Repository settings these rely on

- Dependabot alerts: on. Dependabot security updates: off, so Renovate and Dependabot do not both open the fix.
- Private vulnerability reporting: on.
- Secret scanning and push protection: on. Code scanning default setup: on, extended query suite.
- Allow auto-merge and delete head branches on merge: on.
- The Renovate app (github.com/apps/renovate) is installed on this repository.
- Environment `prod` and the npm trusted publisher name `publish.yml` and `prod`. Changing either stops releases.
- Environment `prod` deploys from the `main` branch and `v*` tags only. Without that limit a workflow on any branch could use the environment npm trusts. Removing `main` from the list stops the automatic releases at the publish job, and removing `v*` stops releases from a tag.
- Actions: "Require actions to be pinned to a full-length commit SHA" is on. Without it only `test/publish-workflow.test.ts` stops an action named by a tag, which its owner can move. With it, a workflow that names an action by tag or branch does not run; actions inside this repository are not affected.
- If you add a rule that requires `ci-ok` on `main`, let the GitHub Actions app bypass it (the release commit has no CI run of its own), and then you can turn on `platformAutomerge` in `renovate.json`.
