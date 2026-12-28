// The jobs the Non-blocking commands tools keep: one JSON record and one log per job, on this machine under
// `~/.pi/roam-background/<conversation>/` (`PI_BACKGROUND_JOBS` overrides the folder). Plain Node: files only, so the
// tools and the job task share them across worker restarts.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { JOB_LIMITS } from "./contract.ts";

/** What a job is doing, or how it ended. */
export type JobState = "running" | "done" | "failed" | "stopped";

/** One job's record, as `job.json` holds it. */
export type JobRecord = {
	readonly job: number;
	readonly label: string;
	readonly command: string;
	readonly state: JobState;
	/** Milliseconds since the epoch. */
	readonly startedAt: number;
	readonly endedAt?: number;
	/** The command's exit code, when it ran to an end. */
	readonly exitCode?: number;
	/** Why it failed or was stopped. */
	readonly error?: string;
};

/** The folder the job records of every conversation live under. */
export function jobsFolder(): string {
	return process.env.PI_BACKGROUND_JOBS ?? path.join(homedir(), ".pi", "roam-background");
}

/** One conversation's folder: `conversations` are numbers (Durable's); a string is taken as it is. */
export function conversationFolder(conversation: string | number): string {
	return path.join(jobsFolder(), String(conversation));
}

export function recordPath(conversation: string | number, job: number): string {
	return path.join(conversationFolder(conversation), `${job}.json`);
}

export function logPath(conversation: string | number, job: number): string {
	return path.join(conversationFolder(conversation), `${job}.log`);
}

/** Writes (or rewrites) a job's record. */
export function writeJob(conversation: string | number, job: JobRecord): void {
	mkdirSync(conversationFolder(conversation), { recursive: true });
	writeFileSync(recordPath(conversation, job.job), `${JSON.stringify(job)}\n`, "utf8");
}

/** Reads one job's record, `undefined` when there is none (or it cannot be read). */
export function readJob(conversation: string | number, job: number): JobRecord | undefined {
	try {
		const parsed = JSON.parse(readFileSync(recordPath(conversation, job), "utf8")) as JobRecord;
		return typeof parsed?.job === "number" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** The conversation's jobs, newest first, at most `limit`. */
export function listJobs(conversation: string | number, limit: number = JOB_LIMITS.list): JobRecord[] {
	const folder = conversationFolder(conversation);
	if (!existsSync(folder)) return [];
	const jobs: JobRecord[] = [];
	for (const name of readdirSync(folder)) {
		const match = /^(\d+)\.json$/.exec(name);
		if (match === null) continue;
		const job = readJob(conversation, Number(match[1]));
		if (job !== undefined) jobs.push(job);
	}
	jobs.sort((a, b) => b.startedAt - a.startedAt || b.job - a.job);
	return jobs.slice(0, limit);
}

/** Appends a chunk of output to a job's log. */
export function appendLog(conversation: string | number, job: number, chunk: string): void {
	if (chunk === "") return;
	mkdirSync(conversationFolder(conversation), { recursive: true });
	appendFileSync(logPath(conversation, job), chunk, "utf8");
}

/** The last `max` characters of `text`, with a leading ellipsis when it was cut. */
export function tail(text: string, max: number): string {
	if (text.length <= max) return text;
	return `…${text.slice(text.length - (max - 1))}`;
}

/** The last `max` characters of a job's output so far, and whether it wrote more. */
export function readJobOutput(
	conversation: string | number,
	job: number,
	max: number = JOB_LIMITS.output,
): { readonly output: string; readonly cut: boolean } {
	let text = "";
	try {
		text = readFileSync(logPath(conversation, job), "utf8");
	} catch {
		return { output: "", cut: false };
	}
	const cut = text.length > max;
	return { output: tail(text, max), cut };
}

/** A label for a command that was given none: its first words, one line, cut. */
export function labelFor(command: string): string {
	const line = command.replace(/\s+/g, " ").trim();
	if (line === "") return "command";
	return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** How long something took, in words: "0.4 s", "12 s", "2 min 5 s", "1 h 2 min". */
export function durationText(ms: number): string {
	const seconds = Math.max(0, ms) / 1000;
	if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
	const whole = Math.round(seconds);
	const minutes = Math.floor(whole / 60);
	const rest = whole % 60;
	if (minutes < 60) return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
	const hours = Math.floor(minutes / 60);
	const mins = minutes % 60;
	return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`;
}

/**
 * The message the conversation receives when a job ends: what it was, how it went, and the tail of its output. Plain
 * text: the harness puts the sender block in front of it.
 */
export function jobMessage(job: JobRecord, output: string): string {
	const how =
		job.state === "stopped"
			? "stopped"
			: job.exitCode !== undefined
				? `exit code ${job.exitCode}`
				: (job.error ?? "failed");
	const took = job.endedAt === undefined ? "" : ` after ${durationText(job.endedAt - job.startedAt)}`;
	const lines = [
		`Background job "${job.label}" (job ${job.job}) ended${took}: ${how}.`,
		`Command: ${job.command}`,
		job.error !== undefined && job.exitCode !== undefined ? `Error: ${job.error}` : undefined,
		"",
		output.trim() === "" ? "(no output)" : `Output (last part):\n${output}`,
	].filter((line): line is string => line !== undefined);
	return lines.join("\n");
}
