import { execFile, spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { sshArguments } from "@earendil-works/pi-roam/v1/server";
import type { Target } from "./targets-contract.ts";
import { USER } from "./cloud.ts";

const run = promisify(execFile);

export async function generateKey(): Promise<{
	privateKey: Buffer;
	publicKey: string;
}> {
	const dir = await mkdtemp(join(tmpdir(), "prhc-key-"));
	const path = join(dir, "key");
	try {
		await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path], {
			timeout: 10_000,
		});
		const publicKey = (await readFile(`${path}.pub`, "utf8"))
			.trim()
			.split(/\s+/)
			.slice(0, 2)
			.join(" ");
		return { privateKey: await readFile(path), publicKey };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export async function scanVerifiedKey(
	ip: string,
	fingerprint: string,
): Promise<string> {
	let stdout: string;
	try {
		({ stdout } = await run("ssh-keyscan", ["-T", "5", "-t", "ed25519", ip], {
			timeout: 8_000,
		}));
	} catch {
		throw new Error(
			"SSH is not answering yet. Wait for the Hetzner console to show the Pi Roam fingerprint.",
		);
	}
	for (const line of stdout.split("\n")) {
		const [, type, blob] = line.trim().split(/\s+/);
		if (type !== "ssh-ed25519" || !blob || !/^[A-Za-z0-9+/=]+$/.test(blob))
			continue;
		const actual = `SHA256:${createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64").replace(/=+$/, "")}`;
		if (
			actual.length === fingerprint.length &&
			timingSafeEqual(Buffer.from(actual), Buffer.from(fingerprint))
		)
			return `${type} ${blob}`;
	}
	throw new Error(
		"The SSH host fingerprint did not match the console fingerprint. No key was trusted.",
	);
}

export async function checkBootstrap(target: Target): Promise<void> {
	try {
		await run(
			"ssh",
			[...sshArguments(target), "test -f /var/lib/pi-roam-ready"],
			{ timeout: 10_000 },
		);
	} catch {
		throw new Error(
			"Key-only SSH or cloud-init is not ready yet. Check cloud-init and sshguard in the Hetzner console.",
		);
	}
}

export type Agent = {
	target: Target;
	close: () => Promise<void>;
	alive: () => boolean;
};

/** Isolated agent for one VM; worker targets contain paths, never private key bytes. */
export async function openAgent(
	ip: string,
	hostKey: string,
	publicKey: string,
	privateKey: Uint8Array,
): Promise<Agent> {
	const dir = await mkdtemp(join(tmpdir(), "prhc-"));
	const socket = join(dir, "s");
	const identityFile = join(dir, "id.pub");
	const knownHostsFile = join(dir, "hosts");
	const hostKeyAlias = "pi-hcloud";
	// Command mode ends the agent when cat exits; cat sees EOF if Pi crashes.
	const child = spawn("ssh-agent", ["-a", socket, "/bin/cat"], {
		stdio: ["pipe", "ignore", "ignore"],
	});
	child.stdin.on("error", () => {});
	let exited = false;
	const done = new Promise<void>((resolve) => {
		const finish = () => {
			exited = true;
			resolve();
		};
		child.once("close", finish);
		child.once("error", finish);
	});
	const close = async () => {
		if (!exited) child.stdin.end();
		await done;
		await rm(dir, { recursive: true, force: true });
	};
	try {
		const end = Date.now() + 5_000;
		while (!(await lstat(socket).catch(() => undefined))?.isSocket()) {
			if (exited || Date.now() >= end)
				throw new Error("Could not start ssh-agent on this Pi.");
			await sleep(25);
		}
		await writeFile(identityFile, `${publicKey}\n`, { mode: 0o600 });
		await writeFile(knownHostsFile, `${hostKeyAlias} ${hostKey}\n`, {
			mode: 0o600,
		});
		await new Promise<void>((resolve, reject) => {
			const add = spawn("ssh-add", ["-q", "-"], {
				env: { ...process.env, SSH_AUTH_SOCK: socket },
				stdio: ["pipe", "ignore", "ignore"],
				signal: AbortSignal.timeout(5_000),
			});
			add.once("error", reject);
			add.once("close", (code) =>
				code === 0
					? resolve()
					: reject(new Error("Could not load the SSH key into ssh-agent.")),
			);
			add.stdin.on("error", reject);
			add.stdin.end(privateKey);
		});
		return {
			target: {
				host: ip,
				user: USER,
				identityFile,
				identityAgent: socket,
				configFile: "/dev/null",
				knownHostsFile,
				hostKeyAlias,
			},
			close,
			alive: () => !exited,
		};
	} catch (error) {
		await close();
		throw error;
	}
}
