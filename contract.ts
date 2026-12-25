import {
	admin,
	bool,
	type IdOf,
	int,
	opt,
	method,
	nul,
	obj,
	oneOf,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { hcloud } from "./plugin.ts";

export const messages = hcloud.messages({
	en: {
		title: "Hetzner Cloud VM",
		connection: "Hetzner Cloud connection",
		credential: "Manage Hetzner API token",
		manage: "Provision and destroy VMs",
		notWorking: "This session cannot work on that Hetzner VM here.",
	},
});

export const Slug = str({ min: 1, max: 40, pattern: "^[a-z0-9][a-z0-9-]*$" });
export const Fingerprint = str({ pattern: "^SHA256:[A-Za-z0-9+/]{43}$" });
export const Plan = obj({ location: Slug, serverType: Slug });
export type Plan = Static<typeof Plan>;
export const VmView = obj({
	phase: oneOf(
		"new",
		"provisioning",
		"verify",
		"ready",
		"destroying",
		"destroyed",
		"error",
	),
	serverId: int(),
	auto: opt(bool()),
	hardened: opt(bool()),
	ip: str(),
	cloudName: str(),
	detail: str(),
});
export type VmView = Static<typeof VmView>;

export const Vm = hcloud.thing("vm", {
	implements: Machine,
	version: 1,
	make: { atLeast: admin, for: "people" },
	input: Plan,
	state: { plan: Plan, vm: VmView },
	methods: {
		provision: method(undefined, nul()),
		verify: method(obj({ fingerprint: Fingerprint }), nul()),
		autoVerify: method(undefined, nul()),
		destroy: method(undefined, nul()),
	},
	ticks: {
		manage: {
			label: messages.message("manage"),
			atLeast: admin,
			for: "people",
			gives: ["plan", "vm", "provision", "verify", "autoVerify", "destroy"],
		},
	},
});
export type VmId = IdOf<typeof Vm>;
export const VmId = str<VmId>();

/** The fixed Global settings entry; tokens arrive only in a method, never a persisted make input. */
export const ApiToken = str({ min: 1, max: 256 });
export const ApiTokenInput = obj({ token: ApiToken });
export const Connection = hcloud.thing("connection", {
	version: 1,
	seed: { name: "Hetzner Cloud connection", input: {} },
	input: obj({}),
	state: { configured: bool() },
	methods: { saveToken: method(ApiTokenInput, nul()) },
	ticks: {
		credential: {
			label: messages.message("credential"),
			for: "people",
			atLeast: admin,
			gives: ["configured", "saveToken"],
		},
	},
});
