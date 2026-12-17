# Rigel Archive

Project notes for agents.

## Conventions

- **After every deployment, check Cloudflare for anything left running that keeps billing.** The main risk is the `rigel-archive-processor` container (standard-4, 12 GiB, billed by running time): confirm it goes back to sleep once its queues are empty, and that no extra instances, Durable Objects, crons or other resources were added or left active by the deploy. Report anything unexpected to the user before moving on, so there are no surprise charges.

## Where to look

- `README.md`: the technical reference — setup, Cloudflare resources, the processing container, the public site, the admin's features, tests.
- The design doc 「Rigel Theatre 粉丝网站设计方案」 (link at the top of the README): the product design. Its main tab's 决策记录 table holds every decision as it stands; the 公开站方案 tab is the current public-site design (code comments cite its sections as 设计文档「公开站方案 · …」).
- `tools/site-check/`: browser checks of the public site (crawl, layout at eight widths, interactions, player). Rerun them after changing the public site; mind the production rate limit noted in its README.
