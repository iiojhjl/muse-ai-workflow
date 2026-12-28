# Muse AI Workflow

## I put four AIs in one group chat — and made them see each other talk

Ever feel like **one AI is not enough, but four AIs are exhausting**?

GPT is great at code, DeepSeek reasons cheaply, Doubao gets Chinese internet culture, Gemini reads long documents. So you open four windows and copy-paste back and forth, carrying A's answer to B and B's opinion back to A. **You become the messenger between four AIs** — while they never see what the others said, talk past each other, and leave the final synthesis to you.

This project exists to fix exactly that:

> **Put GPT, DeepSeek, Doubao, and Gemini in one group chat with one shared timeline.**
> Before any member speaks, it reads the **full original transcript** — no middleman paraphrase, no lossy summary. They can see each other's views, poke holes, and build on each other's work. Muse acts as group host: breaking down tasks, assigning members, and summarizing into meeting notes. You just say one sentence in the group, or @ whoever you want.

We went one step further and built the team a **3D virtual headquarters**: a five-story office building with a rooftop garden, where AI employees work at desks, hold meetings, and ride elevators — task boards, approvals, and progress at a glance. Who's busy, who's idle, where work is stuck: open the page and you know. Key updates can also be pushed to WeChat, so you stay in the loop away from your desk.

This repo packages that workflow as a **reusable open-source skeleton**: group-chat service, 3D workspace, reverse proxy, Docker stack, and integration docs. Clone it, plug in your own model credentials, and run.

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

### 🗨️ Multi-model AI group chat
- **Shared transcript**: one timeline is the single source of truth; every member reads the full original record before speaking — no paraphrasing.
- **@mentions**: @ someone and only they speak; typing @name in the input counts too.
- **Group rules**: with no mention, only the host replies (no noise); new topics get auto-broken-down by the host, then members speak in turn.
- **Quote replies**: reply to a specific message without losing context.
- **Summary cards**: one click turns the discussion into meeting notes with conclusions and action items.
- **Real-time**: WebSocket `/ws` push, live member online status.

### 🏢 3D virtual headquarters
- Five-story office + basement server room + rooftop garden scene design (dusk-blue palette, warm lighting, glass curtain walls).
- AI employees with desks and states — working, in meetings, getting coffee, idle — driven by real tasks, not theater.
- Task boards, dependency chains, approval queues, project progress, notes-to-action-items.
- ⚠️ Honest note: `services/workspace-3d/` in this repo is a **static placeholder page** for port/deployment verification; the full 3D scene is yours to wire up following [docs/3d-workspace.md](docs/3d-workspace.md) (Three.js etc.).

### 🔌 Model integration (two routes)
- **Official APIs (recommended)**: any OpenAI-compatible endpoint works via `MODEL_API_BASE / MODEL_API_KEY / MODEL_NAME`. Compliant and stable.
- **Free web reverse-proxy**: turn free web chat versions into a local OpenAI-compatible gateway. Cheaper, but **risks account bans** — see limitations below and [docs/reverse-proxy.md](docs/reverse-proxy.md).
- Unconfigured members reply with clearly labeled **demo echoes** — never fake model output.

### 🚀 Deployment
- **Docker Compose one-command stack**: group chat (3000) + 3D workspace (8080) + Nginx reverse proxy.
- **Nginx first, Caddy alternative**: only 80/443 public; internal ports stay on loopback/container network.
- All config via `.env` placeholders; real credentials never enter the repo.

## Who it's for

- People juggling multiple AIs who are sick of copy-pasting between windows;
- Anyone building an "AI team" that divides work — coding, content, research, decision support;
- Developers who want multi-model orchestration, shared context, and task visualization as a starting point.

Not for: people looking for a ready-made SaaS. This is a skeleton — bring your own model credentials, and wire up the full 3D scene yourself.

## Quick start

```bash
git clone https://github.com/iiojhjl/muse-ai-workflow.git
cd muse-ai-workflow
cp .env.example .env        # fill in your own model endpoint & credentials; never commit .env
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

Without Docker, run the group-chat service directly (zero dependencies, Node ≥ 18):

```bash
cd services/group-chat && node server.js   # listens on 3000 by default
```

Open `http://127.0.0.1:3000/` for the group chat. The 3D placeholder lives at `services/workspace-3d/index.html`, served on 8080 under Compose. Before going public, follow [docs/reverse-proxy.md](docs/reverse-proxy.md) for Nginx and certificates (`cp nginx/default.conf.example nginx/default.conf` plus your certs).

## Architecture

```
Browser ──HTTPS/WSS──▶ Nginx (80/443, the only public entry)
                         ├─ /        → 3D workspace static service (container :8080)
                         ├─ /chat/   → AI group-chat web service (container :3000)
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
│   ├── 3d-workspace.md        # 3D placeholder notes & extension path
│   └── security-and-faq.md    # Credential hygiene, redaction checklist, FAQ
├── nginx/default.conf.example # Nginx config example
├── services/
│   ├── group-chat/            # Zero-dependency Node group-chat service (hand-rolled WebSocket)
│   └── workspace-3d/          # 3D workspace static placeholder + nginx hosting
└── video/                     # Intro video script, subtitles, cover, publish copy
```

## Honest limitations & risks

- **This is a reusable skeleton, not a commercial product replica.** The group-chat service runs as-is; the 3D HQ in-repo is a placeholder page — the full scene is yours to build.
- **Bring your own model credentials.** No real API keys, tokens, or cookies are bundled; official APIs are pay-as-you-go at your expense.
- **Reverse-proxying risks bans.** Accessing free web versions through unofficial means may violate vendor terms and can get accounts rate-limited or banned. If you do it: use throwaway accounts, bind to 127.0.0.1 only, disable telemetry, pace your calls, and bear the consequences. Official APIs are the safe route.
- **WeChat push is not in this repo.** The original workflow used a third-party bridge; bring your own channel — only the design is documented here.
- **Not affiliated with or endorsed by** any model vendor mentioned (OpenAI, Google, DeepSeek, ByteDance, Alibaba, etc.). Names and trademarks belong to their owners, used for technical description only.

## License

[Apache-2.0](LICENSE), see [NOTICE](NOTICE). Provided "as is", without warranty.
