# Memento

[简体中文](README.zh-CN.md)

Memento is a local worldbook for long-running tabletop and chat-based RPGs. Save rules, characters, state changes, original story text, and checkpoints by world and branch. Use the web app to manage them or connect an MCP client on the same device.

## Run locally

You need Node.js 22.13 or newer.

```sh
npm ci
npm run db:local
npm run dev
```

Open http://127.0.0.1:5173/. **Mistport Chronicle** is a fictional example. Use **Manage worlds** to start your own. The app follows the browser's language on the first visit. Use **English** or **中文** in the header to switch. Your preference stays in the browser.

Wrangler emulates D1 and R2 locally and keeps saves in `.wrangler/`. Use **Settings → Export JSON backup** to make a portable copy.

## Connect an MCP client

Use `http://127.0.0.1:5173/mcp` with Streamable HTTP. Adjust the port if your server uses a different one.

- Open **User guide** in the app for English setup and play instructions.
- Call `resume_world` to resume a saved campaign.
- Call `prepare_turn` to assemble rules, current state, and relevant memory.
- In smart mode, the client submits new story text and saves at event boundaries. The original story and rules keep their written language.

The development server binds to loopback. Remote deployment requires separate authentication and access controls.

## Features

- Character, rule, and state tracking scoped to each world and branch.
- Event-based saves, draft recovery, conflict review, and offscreen agendas.
- Checkpoints, rewinds, branches, and searchable story history.

## Development checks

```sh
npx tsc --noEmit
npm test
```

[MIT License](LICENSE)
