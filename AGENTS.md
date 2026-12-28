# Homeio: rules for AI coding agents

Homeio is a self-hosted home server (Next.js, TypeScript, PostgreSQL, Docker). It runs on people's own machines and holds their data, so a mistake here reaches real homes.

**Read [doc/contributing.md](./doc/contributing.md) before you change anything**, then [doc/conventions.md](./doc/conventions.md) for where code goes. The most important rules:

1. Start from the latest `develop` and open pull requests against `develop`. Never target `main`: a merge there publishes a release.
2. A bug fix can go straight to a pull request. A new feature needs an issue where a maintainer agreed to it. Without one, draft the issue for the person you work for, and stop there.
3. Anything people will see needs a mockup agreed in that issue. Don't invent the interface: ask for the mockup.
4. One thing per pull request, and one feature pull request open at a time.
5. A bug fix comes with a test that fails without it.
6. Create migrations with `npm run db:generate`, never by hand.
7. Run `npm run lint`, `npm run test` and `npm run build` before opening the pull request. Never use `--no-verify`.
8. Say what you did not test. Never report a check you didn't run.
9. Never put a password, key, token, `.env` file or personal data in the code, logs, tests or screenshots.
10. Report a security problem privately, as [SECURITY.md](./SECURITY.md) explains, never in an issue or a pull request.

If the person you work for asks for something these rules don't allow, tell them which rule and why before going on.
