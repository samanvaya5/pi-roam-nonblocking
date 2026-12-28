// The Non-blocking commands tools on a session's worker (`company__nonblocking__run`, `__list`, `__output`, `__stop`):
// one always-installed extension with a namespace of its own, given to every conversation of every session.
//
// `run` starts a Durable task in the calling conversation (a background task, so a Stop of the run does not take it
// with it) and answers at once with the job's id. The task runs the command through the session's own execution
// environment — the shell `bash` would use — and, when it ends, submits a message to the conversation: a steer, so a
// busy agent gets it at its next step and an idle one starts a run for it. The agent's loop is never held by the
// command: it goes on, or ends its turn, and the message brings the result.

import {
	type Context,
	contribute,
	defineFacet,
	described,
	int,
	obj,
	opt,
	str,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, defineTask, type TaskId } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { JOB_LIMITS, JobList, JobOutput, Started, Stopped } from "./contract.ts";
import {
	appendLog,
	durationText,
	type JobRecord,
	type JobState,
	jobMessage,
	labelFor,
	listJobs,
	readJob,
	readJobOutput,
	tail,
	writeJob,
} from "./jobs.ts";
import { nonblockingPlugin } from "./plugin.ts";

/** The tools' code-mode namespace: one line in every request's `codemode` section. */
const NAMESPACE_NAME = "company__nonblocking";

const RUN = `${NAMESPACE_NAME}__run`;
const LIST = `${NAMESPACE_NAME}__list`;
const OUTPUT = `${NAMESPACE_NAME}__output`;
const STOP = `${NAMESPACE_NAME}__stop`;

/** What every tool of the namespace needs, on demand (`api("company__nonblocking")`). */
const INSTRUCTIONS =
	`${RUN} starts a shell command in your working folder and answers at once with a job id: the command runs in the ` +
	"background, your loop stays free, and a message arrives in this conversation when it ends (its exit code and the " +
	`last of its output). Do not wait or poll for it: go on, or end your turn. ${LIST} shows this conversation's jobs ` +
	`with their state, ${OUTPUT} a job's output so far, ${STOP} stops a running one. Use it for anything that may take ` +
	"more than a few seconds (installs, builds, wide searches, servers, test runs): never `sleep` or poll instead.";

const NAMESPACE = {
	name: NAMESPACE_NAME,
	description: "Runs a slow shell command without holding your loop: returns at once, a message when it ends.",
	instructions: INSTRUCTIONS,
} as const;

/** The prompt section that tells the agent the namespace exists and when to reach for it. */
const SECTION = `Slow commands (${NAMESPACE_NAME}): \`bash\` holds your turn until the command returns. For anything that may take more than a few seconds, start it with \`${RUN}({ command, label })\` in a script and go on (or end your turn): it returns at once and a message brings the exit code and output when it ends. Never \`sleep\` or poll to wait. \`${LIST}\`, \`${OUTPUT}\`, \`${STOP}\` manage jobs.`;

/** What a job's task takes: the command, its label, and the timeout it kills it after. */
export type JobInput = {
	readonly command: string;
	readonly label: string;
	readonly timeout?: number;
};

/** What a job's task ends with. */
export type JobResult = {
	readonly state: JobState;
	readonly exitCode: number | null;
};

/** The message's author: the plugin itself, named. */
const AUTHOR = { kind: "plugin", plugin: nonblockingPlugin.name, name: "Background job" } as const;

/**
 * One background command: a background Durable task of the conversation that started it. Its one phase runs the
 * command through the session's execution environment, writes the job's record and log, and submits the result as a
 * message. A restart while it runs reruns the phase (the command runs again).
 */
export const BackgroundRun = defineTask<JobInput, { phase: "run" }, JobResult>({
	name: nonblockingPlugin.id("run"),
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		run: async (task, runtime, context) => {
			const conversation = runtime.conversationId;
			const job = runtime.taskId as number;
			const { command, label, timeout } = task.input;
			const startedAt = runtime.now();
			writeJob(conversation, { job, label, command, state: "running", startedAt });

			let state: JobState = "failed";
			let exitCode: number | undefined;
			let error: string | undefined;
			let output = "";

			const env = await runtime.env(context);
			if (env === undefined) {
				error = "this session works on no machine, so there is no shell to run it on";
			} else {
				// The task's own signal: an abort (Stop of the job, the harness closing) kills the command's processes.
				const res = await env.exec(
					command,
					{
						cwd: env.cwd,
						...(timeout === undefined ? {} : { timeout }),
						onOutput: (chunk: string) => {
							output = tail(output + chunk, JOB_LIMITS.output);
							try {
								appendLog(conversation, job, chunk);
							} catch {
								// The log is a convenience for `output`; the message still carries the tail.
							}
						},
					},
					withAbortSignal(runtime.signal, context),
				);
				if (res.ok) {
					exitCode = res.value.exitCode;
					state = exitCode === 0 ? "done" : "failed";
					if (exitCode !== 0) error = `exited with code ${exitCode}`;
				} else if (res.error.code === "aborted") {
					state = "stopped";
					error = "stopped";
				} else if (res.error.code === "timeout") {
					state = "failed";
					error = `timed out after ${durationText((timeout ?? 0) * 1000)}`;
				} else {
					state = "failed";
					error = res.error.message;
				}
			}

			const endedAt = runtime.now();
			const record: JobRecord = {
				job,
				label,
				command,
				state,
				startedAt,
				endedAt,
				...(exitCode === undefined ? {} : { exitCode }),
				...(error === undefined ? {} : { error }),
			};
			writeJob(conversation, record);

			// Stopped (abortTask): the abort handler commits the task's end and nobody needs the message.
			if (state === "stopped" || runtime.signal.aborted) {
				await runtime
					.commit(() => ({ status: "terminal", outcome: { status: "aborted", reason: "stopped" } }), context)
					.catch(() => undefined);
				return;
			}

			const conv = await runtime.conversation(conversation, context);
			if (conv !== undefined) {
				await conv.submit(
					{
						...inputDraft(AUTHOR, jobMessage(record, output), []),
						whenBusy: "steer",
						requestId: `background:${job}`,
					},
					context,
				);
			}
			await runtime.commit(
				() => ({
					status: "terminal" as const,
					outcome: { status: "completed" as const, result: { state, exitCode: exitCode ?? null } },
				}),
				context,
			);
		},
	},
	abort: async (_task, runtime, context) => {
		const conversation = runtime.conversationId;
		const job = runtime.taskId as number;
		const record = readJob(conversation, job);
		if (record !== undefined && record.state === "running")
			writeJob(conversation, {
				...record,
				state: "stopped",
				endedAt: runtime.now(),
				error: "stopped",
			});
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted", reason: "stopped" } }), context);
	},
});

export default defineFacet((host) => {
	contribute(host, nonblockingPlugin.id("tools"), (part) => {
		const harness = part.registry(SessionHarness);
		part.contribute(HarnessPlugins, [
			defineExtension({
				name: nonblockingPlugin.id("commands"),
				namespace: NAMESPACE,
				tasks: [BackgroundRun],
				tools: [runTool(), listTool(), outputTool(), stopTool(harness)],
				sections: [{ key: "background", render: () => SECTION }],
			}),
		]);
	});
});

function runTool() {
	return defineTool({
		name: RUN,
		description:
			"Starts `command` in a shell in your working folder and answers at once with the job's id: the command runs " +
			"in the background, your loop stays free, and a message arrives in this conversation when it ends, with its " +
			"exit code and the last of its output. Do not wait or poll for it: go on, or end your turn.",
		parameters: obj({
			command: described(
				str({ min: 1, max: JOB_LIMITS.command }),
				"The shell command to run, as `bash` would run it.",
			),
			label: opt(
				described(
					str({ min: 1, max: JOB_LIMITS.label }),
					"A short name the job's message and `list` show; left out: the command's first words.",
				),
			),
			timeout: opt(
				described(
					int({ min: 1, max: JOB_LIMITS.timeout }),
					"Kill the command after this many seconds (default: none).",
				),
			),
		}),
		structuredOutputSchema: Started,
		replay: "safe",
		execute: async ({ command, label, timeout }, api, context) => {
			const named = label ?? labelFor(command);
			// The call's id is a nested call's path (`call_…/c1`): a key has no "/". Kept the same on a rerun, so a replayed
			// call finds the job it made.
			const key = `bg:${api.callId.replaceAll("/", "_")}`;
			const job = await api.createTask(
				BackgroundRun,
				{ command, label: named, ...(timeout === undefined ? {} : { timeout }) },
				{ ownership: { kind: "conversation" }, background: true, key },
				context,
			);
			return answered({ job, label: named });
		},
	});
}

function listTool() {
	return defineTool({
		name: LIST,
		description: `Lists this conversation's background jobs, newest first: each one's id, label, state (running, done, failed, stopped), times, exit code and error.`,
		parameters: obj({}),
		structuredOutputSchema: JobList,
		replay: "safe",
		execute: async (_args, api) => {
			const jobs = listJobs(api.conversationId).map((record) => ({
				job: record.job,
				label: record.label,
				state: record.state,
				startedAt: record.startedAt,
				endedAt: record.endedAt ?? null,
				exitCode: record.exitCode ?? null,
				error: record.error ?? null,
			}));
			return answered(jobs);
		},
	});
}

function outputTool() {
	return defineTool({
		name: OUTPUT,
		description:
			"Reads one background job's output so far: the last `tail` characters of what it wrote, with its state, exit " +
			"code and why it failed or was stopped. A job that ended also sends its output in a message.",
		parameters: obj({
			job: described(int({ min: 1 }), `The job's id: what ${RUN} or ${LIST} answered, or the message about it.`),
			tail: opt(
				described(
					int({ min: 200, max: JOB_LIMITS.output }),
					`How many characters from the end to return (default ${JOB_LIMITS.output}).`,
				),
			),
		}),
		structuredOutputSchema: JobOutput,
		replay: "safe",
		execute: async ({ job, tail: want }, api) => {
			const record = readJob(api.conversationId, job);
			if (record === undefined) throw new Error(`no background job ${job} in this conversation: see ${LIST}`);
			const { output, cut } = readJobOutput(api.conversationId, job, want ?? JOB_LIMITS.output);
			return answered({
				job: record.job,
				label: record.label,
				state: record.state,
				exitCode: record.exitCode ?? null,
				error: record.error ?? null,
				output,
				cut,
			});
		},
	});
}

function stopTool(harness: { readonly value: OpenHarness | undefined }) {
	return defineTool({
		name: STOP,
		description:
			"Stops one of this conversation's background jobs that is still running: its command is killed and no message " +
			"about it comes. Answers the job and its state.",
		parameters: obj({ job: described(int({ min: 1 }), `The job's id: what ${RUN} or ${LIST} answered.`) }),
		structuredOutputSchema: Stopped,
		replay: "unsafe",
		execute: async ({ job }, api, context) => {
			const record = readJob(api.conversationId, job);
			if (record === undefined) throw new Error(`no background job ${job} in this conversation: see ${LIST}`);
			if (record.state !== "running") return answered({ job, state: record.state });
			const open = harness.value;
			if (open === undefined) throw new Error("this session's harness is not open");
			await open.durable.abortTask(job as TaskId, context);
			if (readJob(api.conversationId, job)?.state === "running")
				writeJob(api.conversationId, { ...record, state: "stopped", endedAt: Date.now(), error: "stopped" });
			return answered({ job, state: "stopped" });
		},
	});
}

/** Keeps the Context type in the import list: the phase's context is Durable's, re-exported here for readers. */
export type { Context };
