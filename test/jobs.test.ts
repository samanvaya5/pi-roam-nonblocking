// Plain Node tests of the job records and the words the tools use: no Pi Roam needed.
// Run with `node --test test/jobs.test.ts`.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
	appendLog,
	durationText,
	type JobRecord,
	jobMessage,
	labelFor,
	listJobs,
	readJob,
	readJobOutput,
	tail,
	writeJob,
} from "../jobs.ts";

const folder = mkdtempSync(path.join(tmpdir(), "nonblocking-test-"));
process.env.PI_BACKGROUND_JOBS = folder;
after(() => rmSync(folder, { recursive: true, force: true }));

const at = 1_800_000_000_000;
const job = (over: Partial<JobRecord> = {}): JobRecord => ({
	job: 7,
	label: "install",
	command: "npm install",
	state: "running",
	startedAt: at,
	...over,
});

test("a job's record is written, read back and listed newest first", () => {
	writeJob(1, job({ job: 7, startedAt: at }));
	writeJob(1, job({ job: 8, label: "build", startedAt: at + 5_000 }));
	assert.deepEqual(readJob(1, 7)?.label, "install");
	assert.equal(readJob(1, 99), undefined);
	assert.deepEqual(
		listJobs(1).map((each) => each.job),
		[8, 7],
	);
	// Another conversation's jobs are its own.
	assert.deepEqual(listJobs(2), []);
});

test("the log keeps what the command wrote and its tail is cut with an ellipsis", () => {
	appendLog(3, 1, "first ");
	appendLog(3, 1, "second");
	assert.deepEqual(readJobOutput(3, 1), { output: "first second", cut: false });
	assert.deepEqual(readJobOutput(3, 1, 6), { output: "…econd", cut: true });
	assert.equal(tail("hello", 10), "hello");
	assert.equal(tail("hello", 5), "hello");
	assert.equal(tail("hello", 4), "…llo");
});

test("labelFor takes the command's first words on one line", () => {
	assert.equal(labelFor("  npm   install\n--ignore-scripts"), "npm install --ignore-scripts");
	assert.equal(labelFor(""), "command");
	assert.equal(labelFor("x".repeat(100)).length, 60);
});

test("durationText says seconds, minutes and hours", () => {
	assert.equal(durationText(400), "0.4 s");
	assert.equal(durationText(12_000), "12 s");
	assert.equal(durationText(125_000), "2 min 5 s");
	assert.equal(durationText(3_600_000), "1 h");
	assert.equal(durationText(3_720_000), "1 h 2 min");
});

test("jobMessage says what ended, how, and the output's tail", () => {
	const done = jobMessage(job({ state: "done", endedAt: at + 12_000, exitCode: 0 }), "added 3 packages");
	assert.match(done, /Background job "install" \(job 7\) ended after 12 s: exit code 0\./);
	assert.match(done, /Command: npm install/);
	assert.match(done, /Output \(last part\):\nadded 3 packages/);

	const failed = jobMessage(
		job({ state: "failed", endedAt: at + 2_000, exitCode: 2, error: "exited with code 2" }),
		"",
	);
	assert.match(failed, /ended after 2\.0 s: exit code 2\./);
	assert.match(failed, /\(no output\)/);

	const stopped = jobMessage(job({ state: "stopped", endedAt: at + 1_000, error: "stopped" }), "");
	assert.match(stopped, /ended after 1\.0 s: stopped\./);
});
