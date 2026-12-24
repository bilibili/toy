# bilibili Toy Creator

Send a Toy from idea to review inside DSH: **agent creation → local precheck → preview → explicit submit → data feedback**.

## Who it is for

- Creators who already publish Toys on Bilibili and want an agent in the creation and release loop;
- Creators who want an agent to build a Toy from scratch and follow the platform's review flow;
- Operators who need one place for Toy stats, notifications and publish history.

## Typical workflows

1. **Create from scratch**: choose "Create with the agent" on the home page; the agent works in the current workspace and prechecks the result locally.
2. **Publish an existing package**: choose a local directory, zip or html; `toy_publish` returns a preview link, and `toy_submit` only submits after confirmation.
3. **Update**: change title, cover, icon, visibility, password or activity; metadata-only updates do not need a package.
4. **Review**: inspect PV/UV, interactions and publish history; the home also shows the current weekly picks and official-account videos.

## Workflow

- Install and sign in to the official `toy` CLI in DSH;
- install Toy Skill from the home page and use it from chat;
- the agent calls `toy_*` tools or the full workbench;
- precheck blocks obvious upload failures; uploading only creates a preview;
- submission always requires a second user confirmation;
- results, stats and notifications flow back into DSH.

## Access and data

- The plugin reads local packages and uploads them to Bilibili Toy through the official `toy` CLI on the host;
- CLI-managed credentials never enter the model context;
- the model receives only tool results needed for the current task;
- the plugin sends no telemetry and does not read unrelated files;
- external pages (Toy pages, official account, forum, support) open only on an explicit user click.

## Requirements

- DSH 0.2.x or 0.3.x;
- official `toy` CLI >= v0.8.1;
- network access;
- Node.js and npx for installing or updating Toy Skill;
- a Toy directory, zip or single html on the host.

## Pricing

The plugin itself is free. Model usage is billed by the configured model provider; Toy platform billing, quotas and review rules follow the platform.

## Known limitations

- Upload is preview-only; final submission always requires user confirmation;
- publishing depends on Toy platform permission and review; the plugin does not bypass them;
- paths are host paths; on mobile use the local engine's `/sdcard/Download/` or let the agent create inside the engine;
- DSH Go's DSHRemote relay mode has no web plugin page; use the local engine or an SSH host.
