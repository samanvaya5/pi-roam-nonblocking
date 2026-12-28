# Non-blocking commands

`company.nonblocking` — a Pi Roam plugin that lets an agent start a slow shell command **without holding its loop**:
the tool call returns at once, the command runs in the background, and a message with its exit code and output arrives
in the conversation when it ends.

The agent goes on, or ends its turn; it never sits in an `await` for a command (or writes `sleep 10 && …` to poll for
one).

## What it adds

One code-mode namespace, `company__nonblocking`, in every conversation of every session (a Kanbanestrator card's agent
and a board's orchestrator among them), plus one short prompt section that says when to reach for it:

| Tool | Does |
| --- | --- |
| `company__nonblocking__run({ command, label?, timeout? })` | Starts `command` in a shell in the session's working folder (the shell `bash` uses). Answers `{ job, label }` at once. When the command ends, a message arrives in the same conversation: what it ran, its exit code (or timeout / stop), how long it took, and the last part of its output. |
| `company__nonblocking__list()` | This conversation's jobs, newest first: `{ job, label, state, startedAt, endedAt, exitCode, error }`. `state` is `running`, `done`, `failed` or `stopped`. |
| `company__nonblocking__output({ job, tail? })` | The last `tail` characters of a job's output so far (default 8,000), with its state, exit code and error. |
| `company__nonblocking__stop({ job })` | Stops a running job: its command is killed and no message about it comes. |

```ts
// from a code-mode script
const { job } = await tools.company__nonblocking__run({ command: "npm install --ignore-scripts", label: "install" });
// returns at once — keep working, or end your turn

// … later, a message in the conversation:
//   Background job "install" (job 42) ended after 21 s: exit code 0.
//   Command: npm install --ignore-scripts
//   Output (last part): …
```

## How it works

- `run` creates a Durable task in the calling conversation as a **background** task
  (`{ ownership: { kind: "conversation" }, background: true, key: "bg:<callId>" }`), so a Stop of the current run does
  not take the job with it and a replayed call finds its task again. The tool answers with the task's id as the job's.
- The task's one phase runs the command through the session's own execution environment (`runtime.env()`, the same
  `env.exec` `bash` uses: the session's folder, its shell, its machine). Output streams into `~/.pi/roam-background/
  <conversation>/<job>.log` (bounded to the last 8,000 characters for the message and `output`).
- When the command ends, the task submits a message to its conversation as the plugin (`whenBusy: "steer"`, request id
  `background:<job>`, so a retry after a restart is admitted once) — a busy agent gets it at its next step, an idle one
  starts a run for it, exactly as a subagent's report arrives. Then the task ends.
- A timeout kills only the command's processes (`env.exec`'s `timeout`, in seconds). `stop` aborts the task
  (`Harness.abortTask`), which aborts the exec's context and kills the command; the job's record becomes `stopped`.
- While a job runs, the session's wake is active (a Durable task can run), so the worker stays up to deliver the
  message.

## Install

Into a running Pi Roam (1.12 or newer): **Add plugin** on the Plugins page with this repository's address, or

```sh
pi-roam plugin install https://github.com/samanvaya5/pi-roam-nonblocking
```

It has no runtime dependencies beyond Pi Roam itself.

## Limits

- **Same machine.** The job record and log files live on the machine the worker runs on
  (`~/.pi/roam-background`, or `PI_BACKGROUND_JOBS`). The command itself runs through the session's execution
  environment, so on a session that works on another machine (SSH) the command runs there but `list`/`output` read this
  machine's files.
- **A restart while a job runs reruns it.** A Durable task's phase runs again after a crash or restart (the command is
  started again); write commands that can be repeated, or the job may run twice. `stop` and a normal end are durable.
- **Output kept is the tail**: the message and `output` carry at most the last 8,000 characters (`tail` can ask for
  fewer). The whole log is in the job's `.log` file until you delete it.
- **Same permissions as `bash`**: a job runs with the same rights as any command the agent runs.
- Jobs are per conversation and are never cleaned up automatically: delete `~/.pi/roam-background/<conversation>/` to
  clear them.

## Why

Pi Roam's loop is turn-based: the next model request starts only after every tool call of the round has settled, and
nothing times a tool call out (`bash`'s `timeout` is optional with no default). So a script that awaits a slow thing —
`sleep 12`, a `grep -r` over the project, an `npm install` — holds the whole agent: no thinking, no other call, and a
Kanbanestrator card still takes one of its board's places while it waits. The old Pi had a 3-second loop budget that
turned slow calls into background tasks; this plugin is the agent-chosen version of that for Pi Roam: start it in the
background, get told when it is done.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check    # tsc, biome, pi-roam plugin check (needs Node >= 26.15.1)
npm test         # the job records and message words, plain Node
```

The plugin lives in `company/pi-plugins/company-nonblocking` of the company folder and is installed there as a folder
source of this Pi: edit, then `pi__control__plugins__apply`.
