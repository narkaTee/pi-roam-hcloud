import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { generateKey, openAgent } from "../ssh.ts";

const exec = promisify(execFile);

test("a generated login key is loaded into an isolated OpenSSH agent and cleaned up", async () => {
	const { privateKey, publicKey } = await generateKey();
	try {
		const agent = await openAgent(
			"192.0.2.42",
			publicKey,
			publicKey,
			privateKey,
		);
		privateKey.fill(0);
		try {
			const { stdout } = await exec("ssh-add", ["-L"], {
				env: { ...process.env, SSH_AUTH_SOCK: agent.target.identityAgent },
			});
			assert.ok(stdout.startsWith(publicKey));
			assert.equal(agent.target.configFile, "/dev/null");
			assert.equal(agent.alive(), true);
		} finally {
			await agent.close();
		}
		assert.equal(agent.alive(), false);
		await assert.rejects(stat(agent.target.identityAgent), { code: "ENOENT" });
	} finally {
		privateKey.fill(0);
	}
});
