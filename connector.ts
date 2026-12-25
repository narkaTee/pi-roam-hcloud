import type { Context, Reference } from "@earendil-works/pi-roam/v1";
import {
	connectionFetch,
	piEnvDaemons,
	placedFolder,
	RemoteExecutionEnv,
	remoteUploadsDir,
	sshConnection,
} from "@earendil-works/pi-roam/v1/server";
import {
	keptTerminals,
	type MachineConnector,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Vm, type VmId } from "./contract.ts";
import type { Runtime } from "./runtime.ts";
import type { Target } from "./targets-contract.ts";

function open(target: Target) {
	return sshConnection({
		...target,
		binary: (remote) => {
			const daemon = piEnvDaemons().for(remote);
			if (!daemon)
				throw new Error(
					`No pi-env daemon for ${remote.platform}-${remote.arch}.`,
				);
			return daemon;
		},
	}).connection;
}

export async function probe(target: Target, ctx: Context): Promise<void> {
	const connection = open(target);
	try {
		await connection.info(
			AbortSignal.any([
				...(ctx.abortSignal ? [ctx.abortSignal] : []),
				AbortSignal.timeout(30_000),
			]),
		);
	} finally {
		connection.close();
	}
}

export function connector(
	runtime: Reference<typeof Runtime>,
): MachineConnector {
	return {
		kind: Vm.name,
		connect: async (machine, ctx) => {
			const target = await runtime.target({ machine: machine as VmId }, ctx);
			const connection = open(target);
			try {
				const info = await connection.info(
					AbortSignal.any([
						...(ctx.abortSignal ? [ctx.abortSignal] : []),
						AbortSignal.timeout(30_000),
					]),
				);
				const env = new RemoteExecutionEnv({
					connection,
					id: `narkatee.hcloud:${machine}`,
					cwd: "/",
				});
				const home = await placedFolder(env, info.home, ctx);
				if (!home.ok) throw home.error;
				const http = connectionFetch(connection);
				return {
					host: {
						env,
						platform: "posix",
						hidden: [],
						home: home.value,
						uploads: remoteUploadsDir(info),
						terminals: keptTerminals(connection),
						fetch: http.fetch,
					},
					close: () => {
						http.close();
						connection.close();
					},
				};
			} catch (error) {
				connection.close();
				throw error;
			}
		},
	};
}
