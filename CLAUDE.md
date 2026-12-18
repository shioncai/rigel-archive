# Rigel Archive

Project notes for agents.

## Conventions

- **After every deployment, check Cloudflare for anything left running that keeps billing.** The main risk is the `rigel-archive-processor` container (standard-4, 12 GiB, billed by running time): confirm it goes back to sleep once its queues are empty, and that no extra instances, Durable Objects, crons or other resources were added or left active by the deploy. Report anything unexpected to the user before moving on, so there are no surprise charges.

- **This repository is public.** `README.md` is written in English for outside readers. Keep links to private documents, account details and other internal notes out of it and every other tracked file; they belong in `workspace/` (git ignores it).

## Where to look

- `README.md`: what the project is, its architecture, local development, tests, how the main parts work, deployment.
- `workspace/notes/技术手册.md`: the internal technical manual (in Chinese, on the owner's machine only): implementation notes for every feature, Cloudflare resources, the workspace, and where the product design and its decisions are kept. Read the relevant part before working on a feature, and update it afterwards; change the README only when something outside readers need has changed.
- `tools/site-check/`: browser checks of the public site (crawl, layout at eight widths, interactions, player). Rerun them after changing the public site; mind the production rate limit noted in its README.
