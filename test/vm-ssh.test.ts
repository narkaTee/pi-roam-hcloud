import assert from "node:assert/strict";
import { test } from "node:test";
import { vmEnvId, vmSshOptions } from "../vm-ssh.ts";

const target = {
	host: "192.0.2.42",
	user: "piworker",
	identityFile: "/test/id.pub",
	identityAgent: "/test/agent",
	configFile: "/dev/null",
	knownHostsFile: "/test/hosts",
	hostKeyAlias: "pi-hcloud",
};

test("VM environment IDs keep the plugin namespace and machine ID", () => {
	assert.equal(vmEnvId("machine-one"), "narkatee.hcloud:machine-one");
});

test("VM SSH options preserve the target and require a daemon for the remote platform", () => {
	const { binary, ...options } = vmSshOptions(target, () => ({
		for: ({ platform, arch }) => (platform === "linux" && arch === "arm64" ? "/test/pi-env-linux-arm64" : undefined),
	}));
	assert.deepEqual(options, target);
	const remote = { platform: "linux" as const, home: "/home/piworker", warnings: [] };
	assert.equal(binary({ ...remote, arch: "arm64" }), "/test/pi-env-linux-arm64");
	assert.throws(() => binary({ ...remote, arch: "x64" }), /No pi-env daemon for linux-x64/);
});
