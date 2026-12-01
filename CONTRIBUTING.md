# Contributing to sfDesk

Thanks for helping. A few things keep the project easy to work on.

## Getting started

See [Building from source](README.md#building-from-source). `npm run dev` gives you the whole interface in a browser with sample data, which is the fastest way to work on screens.

## Pull requests

- **Title it as a Conventional Commit**, for example `feat: add a query tab`, `fix: keep the alias when signing in again` or `docs: explain My Domain sign-in`. Pull requests are squash-merged, the title becomes the commit, and releases and the changelog are built from those titles. A check on each pull request confirms the format.
- Use `feat` for something people will notice, `fix` for a bug fix, and `chore`, `docs`, `refactor`, `test` or `ci` for everything else. Add `!` (as in `feat!:`) for a change that breaks something people rely on.
- Keep each pull request to one change, and include tests for logic you add or change.
- Run `npm run typecheck`, `npm test`, and in `src-tauri` `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` before you push.

## Adding a new sf action

Every `sf` command sfDesk can run is a named function in `src-tauri/src/commands.rs`. To add one:

1. Add a function there that builds the argument list from checked values (see the `check_*` helpers in `sf.rs`). Never pass text from the window straight into the arguments.
2. Register it in `src-tauri/src/lib.rs`.
3. Add a wrapper in `src/lib/backend.ts`, and a matching pretend version in `src/lib/mock.ts`.

## Writing for people

sfDesk is for people who don't live in Terminal. Buttons say what they do ("Open in browser", not "Run org open"), messages say what happened and what to do next, and `sf` commands only appear when *Show sf commands* is on.

## Reporting problems

Use the issue forms to [report a bug](https://github.com/iahmadezzat/sfdesk/issues/new?template=bug.yml) or [suggest a feature](https://github.com/iahmadezzat/sfdesk/issues/new?template=idea.yml). Report security problems privately, as [SECURITY.md](SECURITY.md) explains.

## License

By contributing, you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), like the rest of sfDesk.

## Code of conduct

Be kind and assume good intent. Harassment and personal attacks aren't welcome anywhere in the project, and maintainers may remove comments, issues or contributions that break this.
