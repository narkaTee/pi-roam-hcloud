import {
	method,
	obj,
	Server,
	type Static,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { VmId } from "./contract.ts";
import { hcloud } from "./plugin.ts";

export const Target = obj({
	host: str(),
	user: str(),
	identityFile: str(),
	identityAgent: str(),
	configFile: str(),
	knownHostsFile: str(),
	hostKeyAlias: str(),
});
export type Target = Static<typeof Target>;

export const Targets = hcloud.remote("targets", {
	version: 1,
	params: { workspace: WorkspaceId, machine: VmId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { target: method(undefined, Target) },
});
