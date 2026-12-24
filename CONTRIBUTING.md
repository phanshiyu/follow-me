# Contributing

You need Node 24 or newer, npm 11.17 or newer, and git.

```sh
npm ci                            # runs no install scripts
npm run check                     # lint, type checks and both test suites, as CI does
node bin/follow-me.ts <command>   # run the CLI from source
```

There is no build step while you work: Node runs the TypeScript sources. `npm run build` makes the package that gets published.

- The UI tests drive your installed Chrome.
- Tests run real git against repositories built by `test/fixture-repo.ts`.
- Read [docs/DESIGN.md](docs/DESIGN.md) before changing `src/`. [docs/architecture.mmd](docs/architecture.mmd) is the intended layout of the modules.
- Commits follow Conventional Commits, small and ordered, with a short body saying why.
- Write down a decision that isn't obvious with `scripts/log-decision.sh`.
- If the page changes how it looks, retake the screenshots with `node scripts/screenshots.ts`. It builds the page, stages a sample branch and writes `assets/screenshots/`, light and dark.

[SECURITY.md](SECURITY.md) covers reporting a vulnerability and how dependencies are handled. [docs/releasing.md](docs/releasing.md) covers releases.
