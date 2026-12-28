<p align="center">
  <img src="./assets/prod/t4-1024.png" width="96" height="96" alt="T4 logo" />
</p>

<h1 align="center">T4</h1>

<p align="center">Your coding AIs, working together as one team.</p>

> **T4 is unofficial.** It is a fork based on the T3 Code source code. It is not made, endorsed or supported by T3 Tools, Inc., and is not affiliated with them. For the official app, go to [t3.codes](https://t3.codes).

## What T4 adds

- **AI teams.** Pick a leader, builders and a tester. The leader plans, and T4 hands out the work. See [AI teams](./docs/user/ai-teams.md).
- **Big screen.** Watch what every AI is doing and how many tokens it uses.
- **Night queue.** Line up jobs to run while you are away.
- **Code editor.** It can open in its own window, with a terminal inside.
- **Skill market.** Find skills and install them for your AIs.
- **Phone alerts.** Get a message when an AI needs you.

## Install on Windows

There is no installer yet, so you build T4 from this code. You need [Git](https://git-scm.com/download/win) and at least one AI tool that is installed and signed in, such as Claude Code or OpenCode.

1. Install Vite+, then open a new PowerShell window:

   ```powershell
   irm https://vite.plus/ps1 | iex
   ```

2. Download T4:

   ```powershell
   git clone -c core.longpaths=true https://github.com/ByambaaNull/T4.git
   ```

3. Build it:

   ```powershell
   cd T4
   ```

   ```powershell
   vp i
   ```

   ```powershell
   vp run build:desktop
   ```

4. Start it:

   ```powershell
   vp run start:desktop
   ```

Chats, settings and keys stay on each computer. They are not part of this repository.

## License

The source code is under the [MIT License](./LICENSE), copyright T3 Tools Inc. The T3 Code name, logos and icons belong to T3 Tools, Inc. and are not covered by that license. See [TRADEMARK.md](./TRADEMARK.md).
