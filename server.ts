import {
	type Caller,
	type Ctx,
	contribute,
	defineFacet,
	forbidden,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, callerKey, OwnerAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts, machineStatus } from "@earendil-works/pi-roam/v1/server/environments";
import { CatalogQuery } from "./catalog-contract.ts";
import { connector } from "./connector.ts";
import { Connection, Vm } from "./contract.ts";
import { type GuestConnection, sshGuest } from "./guest.ts";
import { hcloud } from "./plugin.ts";
import { Runtime, serveRuntime } from "./runtime.ts";

async function requireOwner(caller: Caller, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	if (
		caller.kind !== "person" ||
		!(
			await ctx.get(OwnerAccess, {
				callerKey: callerKey({ ...caller, name: "" }),
			})
		).owner.value
	) {
		throw forbidden("Only the Pi owner can manage the Hetzner connection or provision its VMs.");
	}
}

export function createServer(guest: GuestConnection) {
	return defineFacet((host) => {
		serveRuntime(host, guest);
		host.serve(
			CatalogQuery,
			(_params, _principal, _admitted, self) => {
				const runtime = self.get(Runtime, {});
				return { load: (ctx) => runtime.catalog(ctx) };
			},
			{ admit: admitOwner },
		);
		thingServer(host, Connection, {
			implement: ({ thing, caller, self }) => {
				const runtime = self.get(Runtime, {});
				return {
					configured: () => self.derive([runtime.configured], ([configured]) => configured),
					saveToken: async ({ token }, ctx) => {
						await requireOwner(caller, ctx);
						await runtime.saveToken({ thing, token }, ctx);
						return null;
					},
				};
			},
		});
		thingServer(host, Vm, {
			policy: { restrict: {} },
			making: async ({ thing, input, by }, ctx) => {
				if (by.kind !== "person") throw forbidden("Only the Pi owner can create Hetzner VMs.");
				await requireOwner({ kind: "person", person: by.person }, ctx);
				await (await ctx.get(Runtime, {})).setup({ machine: thing, plan: input }, ctx);
			},
			made: async ({ thing }, ctx) => {
				// Only start billing after the Pi entry commits, so it can track an uncertain create.
				await (await ctx.get(Runtime, {})).provision({ machine: thing, afterMake: true }, ctx);
			},
			deleted: async (thing, ctx) => {
				await (await ctx.get(Runtime, {})).forget({ machine: thing }, ctx);
			},
			implement: ({ thing, self, caller }) => {
				const runtime = self.get(Runtime, {});
				const record = runtime.records.at(thing);
				const status = machineStatus(self, thing);
				return {
					status: self.derive([record, status], ([row, connection]) =>
						row.vm.phase === "ready" ? connection : "unavailable",
					),
					plan: () => self.derive([record], ([row]) => row.plan),
					vm: () => self.derive([record], ([row]) => row.vm),
					provision: async (ctx) => {
						await requireOwner(caller, ctx);
						await runtime.provision({ machine: thing }, ctx);
						return null;
					},
					verify: async ({ fingerprint }, ctx) => {
						await runtime.verify({ machine: thing, fingerprint }, ctx);
						return null;
					},
					autoVerify: async (ctx) => {
						await runtime.autoVerify({ machine: thing }, ctx);
						return null;
					},
					destroy: async (ctx) => {
						await runtime.destroy({ machine: thing }, ctx);
						// The standard removal retires the thing and calls its deleted hook.
						// Never remove the retry record if cloud deletion failed or is uncertain.
						return (await ctx.get(Things, {})).remove({ thing }, ctx);
					},
				};
			},
		});
		contribute(host, hcloud.id("connector"), (self) =>
			self.contribute(MachineHosts, connector(self.get(Runtime, {}))),
		);
	});
}

export default createServer(sshGuest);
