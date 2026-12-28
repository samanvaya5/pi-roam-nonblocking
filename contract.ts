// The shapes the Non-blocking commands tools answer (`company__nonblocking__*`), shared by the worker facet and any
// reader. Data only: every facet imports this file.

import { arr, bool, int, nul, obj, oneOf, str, union } from "@earendil-works/pi-roam/v1";

/** Limits of a job's arguments and of what comes back. */
export const JOB_LIMITS = {
	/** A command's greatest length, in characters. */
	command: 20_000,
	/** A label's greatest length, in characters. */
	label: 100,
	/** Longest timeout a `run` takes, in seconds (24 hours). */
	timeout: 86_400,
	/** Characters of a job's output kept for its message and its `output` answer (the tail). */
	output: 8_000,
	/** Jobs `list` answers at most. */
	list: 50,
} as const;

/** What a job is doing, or how it ended. */
export const JobState = oneOf("running", "done", "failed", "stopped");

/** What `__run` answers: the job it started, not yet finished. */
export const Started = obj({
	/** The job's id: pass it to `__output` and `__stop`. */
	job: int({ min: 1 }),
	/** The job's label: its `label` or the command's first words. */
	label: str(),
});

/** One job as `__list` shows it. */
export const JobRow = obj({
	job: int({ min: 1 }),
	label: str(),
	/** What the job does now: `running`, or how it ended (`done`, `failed`, `stopped`). */
	state: JobState,
	/** When the job started, milliseconds since the epoch. */
	startedAt: int({ min: 0 }),
	/** When the job ended, milliseconds since the epoch; `null` while it runs. */
	endedAt: union([int({ min: 0 }), nul()]),
	/** The command's exit code when it ran to an end; `null` while it runs, if it was stopped, or if it never started. */
	exitCode: union([int(), nul()]),
	/** Why it failed or was stopped; `null` otherwise. */
	error: union([str(), nul()]),
});

/** What `__list` answers: the conversation's jobs, newest first. */
export const JobList = arr(JobRow);

/** What `__output` answers: one job and the tail of its output. */
export const JobOutput = obj({
	job: int({ min: 1 }),
	label: str(),
	state: JobState,
	exitCode: union([int(), nul()]),
	error: union([str(), nul()]),
	/** The last `tail` characters of the job's output so far. */
	output: str(),
	/** Whether the output was cut: the job wrote more than `tail` characters. */
	cut: bool(),
});

/** What `__stop` answers: the job and how it stands now. */
export const Stopped = obj({
	job: int({ min: 1 }),
	state: JobState,
});
