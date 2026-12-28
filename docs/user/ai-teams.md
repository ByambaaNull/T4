# AI teams

Press **Team** in the message box to choose which AIs work on a job. One AI leads, and only the AIs you invite can help. You can add or remove one while the team works.

## How a team works

The leader plans once and writes down every task. T4 then does the handing out:

- A task starts as soon as its AI and its files are free. Two tasks that change the same files never run at once.
- A finished task goes straight to the tester. Bugs go back to the AI that built it, up to two times.
- The next task on the same files goes to the helper that already knows them.
- If a helper fails or runs out of usage, the backup finishes its task.

The leader is only called back when everything ended or a task needs a decision, so its turn can be over while the team still works. Press **Stop** in the chat to cancel the tasks that have not started.

## Rules for a job

- **Smart picker**: the leader judges each task and gives easy ones to one AI and hard ones to another. An easy task that goes wrong twice moves to the AI for hard ones.
- **Backup player**: takes over when another AI fails or runs out of usage. If the leader itself stops, the backup continues the chat.
- **Keep fixing until it passes**: when the AI says it is done, T4 runs the project's own type check, build and tests and sends back what fails, up to the number of rounds you allow. The project needs scripts with those names, or a Cargo, Go or pytest setup.
- **Most tokens for this job**: T4 stops the helpers at this limit and asks the leader to finish. An AI's tokens are counted when its turn ends, so a job can go somewhat over.

These rules work with a leader alone too.

## Memory

The **Memory** tab holds what the AIs learned about a project, such as commands that work. Every new chat and helper gets those notes. Add your own, or remove a wrong one.

## Big screen

Open the big screen from the sidebar or with `Ctrl+Alt+W` (`Cmd+Option+W` on a Mac). It shows every AI at work, its current step, and the tokens used. Chats that need you come first. `Ctrl+Alt+J` opens the next AI that needs you from anywhere.

**Looks stuck** means an AI showed no work for 10 minutes, or 30 while a command runs, or made the same call 12 times in a row. If a helper in a team stays stuck, T4 stops it and tells the leader. T4 never stops an AI that you talk to directly.

**Report** shows what finished, what did not and what needs you since you last looked. It uses no tokens.

## Phone alerts

T4 can message your phone when an AI needs you, looks stuck, fails or finishes. The computer that runs T4 must be on.

1. Turn on **Settings → General → Phone alerts**.
2. Install the free [ntfy](https://ntfy.sh) app on your phone.
3. In ntfy, press **+** and type the topic T4 shows.
4. Press **Send a test**.

Alerts contain the name of the chat and pass through the alert server. Anyone who knows your topic can read them, so keep it private.
