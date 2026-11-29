# Contributing

## Workflow

`main` is protected. Nobody pushes to it directly — every change goes through a pull request, including the repo owner's.

1. Branch off `main`: `git checkout -b feat/short-name`
2. Commit and push the branch.
3. Open a pull request against `main`.
4. Answer every review comment. CodeRabbit and Devin Review both review each PR automatically.
5. Once CI is green and the owner has approved, the PR is merged.

## Before you open the PR

```bash
npm run typecheck
npm test
```

`npm test` needs two variables, or `src/config/env.ts` exits at import before a single test runs:

- `DATABASE_URL` — a reachable PostgreSQL database
- `JWT_SECRET` — at least 32 characters

Put both in the `.env` file that `src/config/env.ts` loads. There is no CI workflow in the repository yet, so set them locally before running `npm test`; the workflow will supply its own once it lands.

Both commands must pass. If a test fails for a reason you believe is unrelated, say so in the PR body instead of skipping it.

## Review comments

Every comment gets one of two replies:

- what you changed to address it, or
- why it does not apply here.

Then resolve the thread. A PR with open threads is not ready to merge.

## Secrets

Never commit `.env`, API keys, tokens or service-account files. If you need a new variable, name it in the PR — never paste its value there, because everyone who can read the PR can read the value. The owner provisions the real value in the deployment environment.
