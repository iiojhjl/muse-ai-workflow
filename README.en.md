# Muse AI Workflow

[![Stars](https://img.shields.io/github/stars/iiojhjl/muse-ai-workflow?style=flat-square)](https://github.com/iiojhjl/muse-ai-workflow/stargazers)
[![Forks](https://img.shields.io/github/forks/iiojhjl/muse-ai-workflow?style=flat-square)](https://github.com/iiojhjl/muse-ai-workflow/forks)
[![Release](https://img.shields.io/github/v/release/iiojhjl/muse-ai-workflow?style=flat-square)](https://github.com/iiojhjl/muse-ai-workflow/releases)
[![License](https://img.shields.io/github/license/iiojhjl/muse-ai-workflow?style=flat-square)](LICENSE)

![Muse AI Workflow](docs/social-preview.png)

## I put four AIs in one group chat — and made them see each other talk

Ever feel like **one AI is not enough, but four AIs are exhausting**?

GPT is great at code, DeepSeek reasons cheaply, Doubao gets Chinese internet culture, Gemini reads long documents. So you open four windows and copy-paste back and forth, carrying A's answer to B and B's opinion back to A. **You become the messenger between four AIs** — while they never see what the others said, talk past each other, and leave the final synthesis to you.

This project exists to fix exactly that:

> **Put GPT, DeepSeek, Doubao, and Gemini in one group chat with one shared timeline.**
> Before any member speaks, it reads the **full original transcript** — no middleman paraphrase, no lossy summary. They can see each other's views, poke holes, and build on each other's work. Muse acts as group host: breaking down tasks, assigning members, and summarizing into meeting notes. You just say one sentence in the group, or @ whoever you want.

We went one step further and built the team a **3D virtual headquarters**: a five-story office building with a rooftop garden, where AI employees work at desks, hold meetings, and ride elevators — task boards, approvals, and progress at a glance. Who's busy, who's idle, where work is stuck: open the page and you know. Key updates can also be pushed to WeChat, so you stay in the loop away from your desk.

This repo packages that workflow as a **runnable open-source release**: multi-model group chat, 3D office HQ, reverse proxy, Docker stack, and integration docs. Clone it, run `bash scripts/verify.sh` to self-check (passes in demo mode), plug in your own model credentials, and you have a real four-model work group.

[中文 README](README.md)

---

## What it solves

| Pain point | How this project handles it |
|---|---|
| Multiple AIs in separate windows, endless copy-paste | One group, one timeline, everyone shares the full transcript |
| AIs can't see each other, opinions never collide | Full original transcript before speaking; quote, rebut, build on |
| You break down, chase, and summarize everything yourself | Host role auto-breaks-down topics, assigns members, one-click summary |
| No idea what the AIs are doing or how far work has gotten | 3D HQ visualizes employee status + task board + approval queue |
| Model APIs are pricey / you want free web versions | Local gateway unifies everything behind an OpenAI-compatible API; official API or web reverse-proxy, your choice |
| Away from your desk, nobody reports progress | Key milestones pushed to WeChat (design documented; bring your own channel) |

## Features

### 🗨️ Multi-model AI group chat (`services/group-chat/`, zero-dependency Node)
- **Shared transcript**: one timeline is the single source of truth; every member reads the full original record before speaking — no paraphrasing.
- **Group rules**: no mention → only the host replies; @someone → only they speak; @所有人 (@everyone) → GPT, DeepSeek, Doubao, Gemini speak in turn; new topics get host breakdown + member sign-ups.
- **Member-to-member @ replies**: when members @ each other, the server chains replies automatically — even when your chat page is closed (loop caps included).
- **Auto-advance with an evidence bar**: unfinished goals keep moving — members nudge each other every minute; speeches must carry hard evidence (files/commits/output/links/artifacts), no-evidence rounds pause instead of spinning.
- **White chat UI**: member avatars/colors/status dots, topic list, left/right bubbles, quote replies, Enter to send, @ picker; incremental loading keeps long topics smooth. Messages persist across restarts.
- **Per-member config**: each of the four can point at a different gateway/model; unconfigured members are clearly labeled demo mode — never fake output.

### 🏢 3D virtual headquarters (`services/workspace-3d/`, single-file Three.js)
- B1 server room + five office floors + rooftop garden, cutaway floors: glass curtain walls, dark-bronze fins, warm light strips, desks and screens, a running elevator — dusk-blue by default.
- 12 AI employees walking their floors (labeled demo state); floor focus, day/dusk/night switching, orbit/zoom.
- Group chat opens as a side panel over the 3D view, or switch to pure-chat (hides 3D, pauses rendering); your choice is remembered.

### 🔌 Model integration (two routes)
- **Official APIs (recommended)**: any OpenAI-compatible endpoint works via `MODEL_*`, or per member via `MEMBER_<NAME>_BASE/_KEY/_MODEL`. Compliant and stable.
- **Free web reverse-proxy**: turn free web chat versions into a local OpenAI-compatible gateway. Cheaper, but **risks account bans** — see limitations below and [docs/reverse-proxy.md](docs/reverse-proxy.md).
- Unconfigured members reply with clearly labeled **demo echoes** — never fake model output.

### 🚀 Deployment
- **Docker Compose one-command stack**: group chat (3000) + 3D workspace (8080) + Nginx reverse proxy.
- **Gateways that stay up**: the four local model gateways run under systemd with auto-restart; the watchdog only probes health and issues restarts — after we hit both a health-check false-positive and a watchdog timeout that killed the gateways it had just started. Postmortem and unit templates: [docs/guardian-and-systemd.md](docs/guardian-and-systemd.md) (Chinese).
- **Changelog timeline**: what changed in each major release and milestone is recorded in [CHANGELOG.md](CHANGELOG.md) — major versions only, small iterations are not listed one by one.
- **Nginx first, Caddy alternative**: only 80/443 public; internal ports stay on loopback/container network.
- All config via `.env` placeholders; real credentials never enter the repo.

## Who it's for

- People juggling multiple AIs who are sick of copy-pasting between windows;
- Anyone building an "AI team" that divides work — coding, content, research, decision support;
- Developers who want multi-model orchestration, shared context, and task visualization as a starting point.

Not for: people looking for a ready-made SaaS — bring your own model credentials, and your own domain/certs for public deployment.

## Quick start

Self-check first (zero dependencies: Node ≥ 18 + python3 + curl; passes in demo mode):

```bash
git clone https://github.com/iiojhjl/muse-ai-workflow.git
cd muse-ai-workflow
bash scripts/verify.sh
# Expect: chat/3D health + pages 200, 7 WS group-rule PASSes
# (host-only, @GPT-only, @everyone in order, chained @ replies, incremental load,
#  demo labeling, evidence-bar pause), secret scan clean, VERIFY OK
```

Run without Docker (two terminals):

```bash
node services/group-chat/server.js                 # chat at http://127.0.0.1:3000/
cd services/workspace-3d && python3 -m http.server 8080 --bind 127.0.0.1
# 3D HQ at http://127.0.0.1:8080/ — click "打开群聊" to overlay the chat
```

Connect real models: `cp .env.example .env`, fill in each member's gateway/model
(see [docs/reverse-proxy.md](docs/reverse-proxy.md) for the four gateway shapes), then:

```bash
docker compose up -d --build
curl http://127.0.0.1:3000/health   # "configured" lists connected members
```

Before going public, follow [docs/reverse-proxy.md](docs/reverse-proxy.md) for Nginx and certificates (`cp nginx/default.conf.example nginx/default.conf` plus your certs).

## Architecture

```
Browser ──HTTPS/WSS──▶ Nginx (80/443, the only public entry)
                         ├─ /        → 3D workspace static service (container :8080)
                         ├─ /chat/   → AI group-chat page (container :3000)
                         ├─ /api/    → backend API + SSE live updates (container :3000)
                         └─ /ws      → group-chat WebSocket (upgrade forwarding)
Group chat ──HTTP──▶ Model gateway (OpenAI-compatible, bound to 127.0.0.1 only)
                       ├─ Official APIs (recommended)
                       └─ Local reverse-proxy gateway (free web versions, with risk notes)
```

One core design rule: **the shared group transcript is the single source of truth**. Whoever speaks reads the full original record first; the host breaks down work, assigns, and summarizes — never plays messenger.

## Repository layout

```
├── README.md / README.en.md   # This file and the Chinese version
├── docker-compose.yml         # One-command stack: chat + 3D + Nginx
├── .env.example               # Config template (real credentials go in .env, never committed)
├── docs/
│   ├── reverse-proxy.md       # Nginx reverse proxy & model gateway (Caddy alternative)
│   ├── ai-group-chat.md       # Group-chat design: shared timeline, @ orchestration, adapters
│   ├── 3d-workspace.md        # 3D HQ: scene, interaction, chat overlay, offline use
│   ├── security-and-faq.md    # Credential hygiene, redaction checklist, FAQ
│   └── guardian-and-systemd.md # Gateway watchdog postmortem: systemd supervision
├── deploy/systemd/            # Gateway unit templates + install.sh
├── nginx/default.conf.example # Nginx config example
├── scripts/
│   ├── verify.sh              # One-command self-check: services + rules + scan
│   └── ws-check.js            # WebSocket group-rule check client
├── services/
│   ├── group-chat/            # Zero-dependency Node group-chat service (hand-rolled WebSocket)
│   └── workspace-3d/          # Single-file Three.js 3D HQ + nginx hosting
└── video/                     # Intro video script/subtitles/cover (production paused)
```

## What you get · Differences from the author's workspace

Out of the box: a runnable multi-model group chat (group rules / @everyone / chained
@ replies / auto-advance evidence bar / persistence), a Three.js 3D office HQ
(cutaway floors / walking employees / day-night / floor focus / chat overlay),
four-gateway integration docs, Docker stack, and a one-command self-check.
Add your own model credentials and it runs under the same rules as the author's.

Included since v0.3: member tool bridge (read-only tools auto-run with an
in-chat audit trail; `write_file` goes through an approval queue and is really
written after approval), queued backoff retries when upstreams block
(1→2→5→10 min, merged per member), and a task board in the 3D page
(server-side SQLite task system: cross-device SSE sync, dependency relay,
cross-review, budget gates, idempotency, HttpOnly session auth,
three-tier evidence and approvals that must submit the viewed deliverable version+hash (stale approvals rejected, refresh to re-confirm); 3D staff state
driven by real tasks, no fake progress percentages).
Code is synced to this repo at every major release.

Honest differences (author's workspace keeps iterating; still not included):

| Author's workspace | This repo |
|---|---|
| Gantt, hiring, performance reviews | Not included (task system, board, approvals, budget gates included) |
| Deep chat↔task linkage (speech-to-task writeback, closing reports) | Not included (chat and board coexist; linkage is manual) |
| WeChat push channel (third-party bridge) | Not included; bring your own |
| Tool-bridge hardening (patch_file, encoded-credential gate) | Basic version (3 read tools + write approval + credential-path refusal) |
| Live weather, first-person roaming, furniture editing | Not included |
| Author's own model credentials/logins | Never included; bring your own |

## Honest limitations & risks

- **Video production is paused**: `video/` keeps script/subtitles/cover drafts; only the open-source project itself is maintained right now.
- **Bring your own model credentials.** No real API keys, tokens, or cookies are bundled; official APIs are pay-as-you-go at your expense.
- **Reverse-proxying risks bans.** Accessing free web versions through unofficial means may violate vendor terms and can get accounts rate-limited or banned. If you do it: use throwaway accounts, bind to 127.0.0.1 only, disable telemetry, pace your calls, and bear the consequences. Official APIs are the safe route.
- **WeChat push is not in this repo.** The original workflow used a third-party bridge; bring your own channel — only the design is documented here.
- **Not affiliated with or endorsed by** any model vendor mentioned (OpenAI, Google, DeepSeek, ByteDance, Alibaba, etc.). Names and trademarks belong to their owners, used for technical description only.

## License

[Apache-2.0](LICENSE), see [NOTICE](NOTICE). Provided "as is", without warranty.

If this project gives you ideas, a Star helps more people find it. Issues and PRs are welcome.
