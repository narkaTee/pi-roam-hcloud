import type { PiEnvDaemons, SshConnectOptions } from "@earendil-works/pi-roam/v1/worker";
import { hcloud } from "./plugin.ts";
import type { Target } from "./targets-contract.ts";

export function vmEnvId(machine: string): string {
	return `${hcloud.name}:${machine}`;
}

export function vmSshOptions(target: Target, daemons: () => Pick<PiEnvDaemons, "for">) {
	return {
		...target,
		binary(remote) {
			const daemon = daemons().for(remote);
			if (!daemon) throw new Error(`No pi-env daemon for ${remote.platform}-${remote.arch}.`);
			return daemon;
		},
	} satisfies SshConnectOptions;
}
