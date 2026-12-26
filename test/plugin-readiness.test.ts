import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { until } from "@earendil-works/pi-roam/v1";
import { Runtime } from "../runtime.ts";
import { AUTO_UNAVAILABLE, FINGERPRINT, HOST_KEY, STOP_FAILED } from "./guest-fixture.ts";
import { fakeCloud, TOKEN } from "./hcloud-fixture.ts";
import { pluginTest } from "./plugin-fixture.ts";

test("a VM exposes its pinned SSH target only after guest checks and bootstrap shutdown succeed", async (t) => {
	const app = await pluginTest(t, { fakeGuest: true });
	fakeCloud(t);
	await app.asOwner(async (ctx) => {
		await (await app.settings(ctx)).saveToken({ token: TOKEN }, ctx);
		const { thing, vm } = await app.makeVm(ctx);
		const target = () =>
			app.pi.host.root(async (root) => (await root.get(Runtime, {})).target({ machine: thing }, root), app.context);
		await vm.provision(ctx);
		await until(vm.vm, (row) => row.phase === "verify" && row.detail.includes(AUTO_UNAVAILABLE), ctx);
		await assert.rejects(target(), /VM is not ready/);

		await assert.rejects(vm.verify({ fingerprint: FINGERPRINT }, ctx), { message: STOP_FAILED });
		assert.equal(vm.vm.value.phase, "verify");
		await assert.rejects(target(), /VM is not ready/);

		await vm.verify({ fingerprint: FINGERPRINT }, ctx);
		await until(vm.vm, (row) => row.phase === "ready", ctx);
		const ready = await target();
		assert.equal(ready.host, "127.0.0.1");
		assert.equal(await readFile(ready.knownHostsFile, "utf8"), `${ready.hostKeyAlias} ${HOST_KEY}\n`);
	});
});
