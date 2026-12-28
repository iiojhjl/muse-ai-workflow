# Muse AI Workflow

A reusable open-source skeleton for a **multi-model AI group chat + 3D workspace**: several AI models share one group timeline (every member sees the full original transcript before speaking, instead of receiving a middleman's paraphrase), paired with a visual 3D office space for status display and management.

> **Scope**: This is a reusable skeleton/template, not a full replica of any commercial product. It ships a runnable minimal implementation (WebSocket group-chat service, 3D workspace placeholder page, Nginx reverse-proxy example, Docker Compose stack). Model integration is provided as adapter interfaces and config templates only — **no real API keys, tokens, or cookies are bundled**. Bring your own accounts and credentials.

[中文 README](README.md)

## Architecture

```
Browser ──HTTPS/WSS──▶ Nginx (80/443, the only public entry)
                         ├─ /        → 3D workspace static service (container :8080)
                         ├─ /chat/   → AI group-chat web service (container :3000)
                         └─ /ws      → group-chat WebSocket (upgrade forwarding)
Group chat ──HTTP──▶ Model gateway (OpenAI-compatible, bound to 127.0.0.1 only)
                       ├─ Official APIs (recommended)
                       └─ Local reverse-proxy gateway (see docs/reverse-proxy.md)
```

- Only **80/443** are public; 3000 / 8080 stay inside the container network or on loopback.
- All configuration goes through `.env` (see `.env.example`); real credentials never enter the repo.
- Shared timeline: messages are broadcast in order; @mentions decide who speaks; with no mention, the "host" role replies by default (configurable).

## Quick start

```bash
git clone https://github.com/iiojhjl/muse-ai-workflow.git
cd muse-ai-workflow
cp .env.example .env        # fill in per comments; never commit .env
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

Without Docker, run the group-chat service directly (zero dependencies, Node ≥ 18):

```bash
cd services/group-chat && node server.js   # listens on 3000 by default
```

Open `http://127.0.0.1:3000/` for the group-chat demo page. The 3D workspace placeholder lives at `services/workspace-3d/index.html` and is served on 8080 under Compose.

## Docs

- [Reverse proxy & model gateway](docs/reverse-proxy.md) — Nginx essentials, unifying models behind a local OpenAI-compatible gateway, risk notes (Caddy alternative). (Chinese)
- [AI group chat design](docs/ai-group-chat.md) — shared timeline, @mention orchestration, model adapter interface. (Chinese)
- [3D workspace](docs/3d-workspace.md) — placeholder page and the path to a real 3D scene. (Chinese)
- [Security & FAQ](docs/security-and-faq.md) — credential hygiene, redaction checklist, FAQ. (Chinese)

## Model integration

The group-chat service talks to any **OpenAI-compatible** endpoint via `MODEL_API_BASE` / `MODEL_API_KEY` / `MODEL_NAME`. When unconfigured, member replies are clearly labeled demo echoes — the skeleton never fakes real model output.

## Compliance & disclaimer

- This project is **not affiliated with or endorsed by** any model vendor mentioned (including but not limited to OpenAI, Google, DeepSeek, ByteDance, Alibaba). Names and trademarks belong to their owners and are used for technical description only.
- Accessing third-party free web services through unofficial means may violate their terms of service and risks account bans; evaluate and bear the consequences yourself. Official APIs are recommended.
- Provided "as is" under Apache-2.0, without warranty.

## License

[Apache-2.0](LICENSE), see [NOTICE](NOTICE).
