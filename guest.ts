import type { Context } from "@earendil-works/pi-roam/v1";
import { pullHostKey } from "./bootstrap.ts";
import { probe } from "./connector.ts";
import { checkBootstrap, scanVerifiedKey, stopBootstrap } from "./ssh.ts";
import type { Target } from "./targets-contract.ts";

export type GuestConnection = {
	pullHostKey: typeof pullHostKey;
	scanVerifiedKey: typeof scanVerifiedKey;
	check: (target: Target, ctx: Context) => Promise<void>;
	stopBootstrap: typeof stopBootstrap;
};

export const sshGuest: GuestConnection = {
	pullHostKey,
	scanVerifiedKey,
	stopBootstrap,
	async check(target, ctx) {
		await checkBootstrap(target);
		await probe(target, ctx);
	},
};
