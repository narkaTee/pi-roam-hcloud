import {
	contribute,
	type Context,
	defineFacet,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	chord,
	connectionFetch,
	openProcess,
	piEnvDaemons,
	RemoteExecutionEnv,
	remoteUploadsDir,
	sshConnection,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Vm, type VmId } from "./contract.ts";
import { hcloud } from "./plugin.ts";
import { Targets } from "./targets-contract.ts";

function connections() {
	const kept = new Map<
		VmId,
		{
			signature: string;
			connection: ReturnType<typeof sshConnection>["connection"];
			http: ReturnType<typeof connectionFetch>;
		}
	>();
	let closed = false;
	return {
		async get(machine: VmId, workspace: WorkspaceId, context: Context) {
			const target = await chord(
				async (ctx) =>
					(await ctx.get(Targets, { machine, workspace })).target(ctx),
				context,
			);
			if (closed) throw new Error("Hetzner worker connections were closed.");
			const signature = JSON.stringify(target);
			const entry = kept.get(machine);
			if (entry?.signature === signature) return entry;
			entry?.http.close();
			entry?.connection.close();
			const { connection } = sshConnection({
				...target,
				binary: (remote) => {
					const binary = piEnvDaemons().for(remote);
					if (!binary)
						throw new Error(
							`No pi-env daemon for ${remote.platform}-${remote.arch}.`,
						);
					return binary;
				},
			});
			const next = { signature, connection, http: connectionFetch(connection) };
			kept.set(machine, next);
			return next;
		},
		close() {
			closed = true;
			for (const { connection, http } of kept.values()) {
				http.close();
				connection.close();
			}
			kept.clear();
		},
	};
}

export default defineFacet((host, self) => {
	thingHarness(self, Vm);
	contribute(host, hcloud.id("envs"), (part) => {
		const service = part.open(
			async () => connections(),
			(value) => value.close(),
		);
		part.contribute(MachineEnvs, [
			{
				kind: Vm.name,
				env: async (machine, workspace, location, ctx) =>
					new RemoteExecutionEnv({
						connection: (
							await service.value.get(machine as VmId, workspace, ctx)
						).connection,
						id: `narkatee.hcloud:${machine}`,
						cwd: location.folder,
					}),
				process: async (machine, workspace, location, options, ctx) =>
					openProcess(
						(await service.value.get(machine as VmId, workspace, ctx))
							.connection,
						{ ...options, cwd: location.folder },
					),
				fetch: async (machine, workspace, input, init, ctx) =>
					(await service.value.get(machine as VmId, workspace, ctx)).http.fetch(
						input,
						init,
					),
				uploads: async (machine, workspace, ctx) =>
					remoteUploadsDir(
						await (
							await service.value.get(machine as VmId, workspace, ctx)
						).connection.info(ctx.abortSignal),
					),
			},
		]);
	});
});
