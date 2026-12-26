import assert from "node:assert/strict";
import { test } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { AgentPool } from "../agent-pool.ts";
import { Vm } from "../contract.ts";
import type { Agent } from "../ssh.ts";

const first = ids.thing("first", Vm);
const second = ids.thing("second", Vm);

function fakeAgent(name: string) {
	let alive = true;
	let closes = 0;
	const agent: Agent = {
		target: {
			host: "127.0.0.1",
			user: "piworker",
			identityFile: `${name}/id.pub`,
			identityAgent: `${name}/socket`,
			configFile: "/dev/null",
			knownHostsFile: `${name}/hosts`,
			hostKeyAlias: "pi-hcloud",
		},
		alive: () => alive,
		async close() {
			closes++;
			alive = false;
		},
	};
	return {
		agent,
		exit: () => {
			alive = false;
		},
		closes: () => closes,
	};
}

const unexpectedOpen = async (): Promise<Agent> => assert.fail("unexpected agent startup");

test("a live agent is reused for its VM and closing it does not affect another VM", async () => {
	const pool = new AgentPool();
	const a = fakeAgent("a");
	const b = fakeAgent("b");
	assert.equal(await pool.getOrOpen(first, async () => a.agent), a.agent.target);
	assert.equal(await pool.getOrOpen(second, async () => b.agent), b.agent.target);
	assert.equal(await pool.getOrOpen(first, unexpectedOpen), a.agent.target);

	await pool.close(first);
	assert.equal(a.closes(), 1);
	assert.equal(b.closes(), 0);
	assert.equal(await pool.getOrOpen(second, unexpectedOpen), b.agent.target);
	await pool.closeAll();
	assert.equal(a.closes(), 1);
	assert.equal(b.closes(), 1);
});

test("a dead agent is cleaned up before it is replaced", async () => {
	const pool = new AgentPool();
	const old = fakeAgent("old");
	const replacement = fakeAgent("replacement");
	await pool.getOrOpen(first, async () => old.agent);
	old.exit();
	assert.equal(
		await pool.getOrOpen(first, async () => {
			assert.equal(old.closes(), 1);
			return replacement.agent;
		}),
		replacement.agent.target,
	);
	await pool.closeAll();
	assert.equal(replacement.closes(), 1);
});

test("shutdown rejects new opens and closes an agent that finishes opening late", async () => {
	const pool = new AgentPool();
	const started = Promise.withResolvers<void>();
	const opening = Promise.withResolvers<Agent>();
	const late = fakeAgent("late");
	const result = pool.getOrOpen(first, () => {
		started.resolve();
		return opening.promise;
	});
	const rejected = assert.rejects(result, /plugin is closing/);
	await started.promise;
	await pool.closeAll();
	await assert.rejects(pool.getOrOpen(second, unexpectedOpen), /plugin is closing/);
	opening.resolve(late.agent);
	await rejected;
	assert.equal(late.closes(), 1);
});
