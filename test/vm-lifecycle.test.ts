import assert from "node:assert/strict";
import { test } from "node:test";
import { CloudError, LABEL } from "../cloud.ts";
import { type CloudTransition, ensureServer, removeServer } from "../vm-lifecycle.ts";
import { catalog } from "./catalog-fixture.ts";

const record = {
	owner: "owner",
	createAttempted: false,
	vm: { cloudName: "pi-test", serverId: 0 },
	plan: { location: "fsn1", serverType: "cx23" },
};
const known = {
	...record,
	createAttempted: true,
	vm: { ...record.vm, serverId: 42 },
};
const server = {
	id: 42,
	name: "pi-test",
	labels: { [LABEL]: "owner" },
	public_net: { ipv4: { ip: "192.0.2.1" } },
	status: "running",
};
const noResult = async () => undefined;
const unexpected = async (): Promise<never> => {
	throw new Error("Unexpected call");
};
const read = { get: noResult, find: noResult, catalog: async () => catalog };

function history() {
	const writes: CloudTransition[] = [];
	return {
		writes,
		track: async (transition: CloudTransition) => {
			writes.push(transition);
		},
	};
}

test("create intent is saved before the request; a lost response is reconciled without another POST", async () => {
	const { track, writes } = history();
	const lost = new Error("Response lost");
	await assert.rejects(
		ensureServer(
			read,
			record,
			async () => {
				assert.deepEqual(writes, [{ kind: "create-attempted" }]);
				throw lost;
			},
			track,
		),
		lost,
	);
	assert.equal(
		await ensureServer(
			{ ...read, find: async () => server },
			{ ...record, createAttempted: true },
			unexpected,
			track,
		),
		server,
	);
	assert.deepEqual(writes, [{ kind: "create-attempted" }, { kind: "server-identified", id: 42 }]);
});

test("a definite rejection only clears a first attempt, not a prior ambiguous create", async () => {
	for (const createAttempted of [false, true]) {
		const { writes, track } = history();
		await assert.rejects(
			ensureServer(
				read,
				{ ...record, createAttempted },
				async () => {
					throw new CloudError(422);
				},
				track,
			),
			/HTTP 422/,
		);
		assert.deepEqual(
			writes.map(({ kind }) => kind),
			createAttempted ? ["create-attempted"] : ["create-attempted", "create-rejected"],
		);
	}
});

test("an unavailable image and CPU combination is rejected before the create attempt", async () => {
	const { writes, track } = history();
	await assert.rejects(
		ensureServer(
			read,
			{ ...record, plan: { ...record.plan, serverType: "cax11", image: "ubuntu-24.04" } },
			unexpected,
			track,
		),
		/available, priced plan.*operating system/,
	);
	assert.deepEqual(writes, []);
});

test("an identified but missing server is never replaced automatically", async () => {
	const { writes, track } = history();
	await assert.rejects(
		ensureServer({ get: noResult, find: unexpected, catalog: unexpected }, known, unexpected, track),
		/no longer lists the server/,
	);
	assert.deepEqual(writes, []);
});

test("failed confirmation retains a discovered server ID so the next delete can check it directly", async () => {
	const { writes, track } = history();
	await assert.rejects(
		removeServer(
			{
				get: unexpected,
				find: async () => server,
				delete: async () => {
					assert.deepEqual(writes, [{ kind: "server-identified", id: 42 }]);
				},
				waitGone: async () => {
					throw new Error("Not yet gone");
				},
			},
			{ ...record, createAttempted: true },
			track,
		),
		/Not yet gone/,
	);
	assert.deepEqual(writes, [{ kind: "server-identified", id: 42 }]);
	await removeServer(
		{
			get: async (id) => {
				assert.equal(id, 42);
				return undefined;
			},
			find: unexpected,
			delete: unexpected,
			waitGone: unexpected,
		},
		known,
		track,
	);
	assert.deepEqual(writes, [{ kind: "server-identified", id: 42 }, { kind: "confirmed-gone" }]);
});

test("no match by name after an ambiguous create cannot confirm deletion", async () => {
	const { writes, track } = history();
	await assert.rejects(
		removeServer(
			{
				get: unexpected,
				find: noResult,
				delete: unexpected,
				waitGone: unexpected,
			},
			{ ...record, createAttempted: true },
			track,
		),
		/No matching server found yet/,
	);
	assert.deepEqual(writes, []);
});
