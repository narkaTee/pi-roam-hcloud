import {
	admin,
	bool,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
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
		machinePlan: "Configuration",
		machineConnection: "Connection",
		location: "Location",
		serverType: "Server type",
		operatingSystem: "Operating system",
		debian: "Debian 13",
		ubuntu: "Ubuntu 24.04 LTS",
		makeHint: "Click Make to provision a billable Hetzner server. Billing continues until you delete it.",
		makeMissing: "Select an available server type and location for this operating system.",
		ownerCatalog: "Only the Pi owner can select plans from the Hetzner project.",
		catalogLoading: "Loading current Hetzner plans and prices…",
		catalogFailed:
			"Could not load Hetzner’s catalog. Check your API token in Global Settings → Hetzner Cloud connection.",
		retryCatalog: "Retry catalog",
		pickLocation: "Select a location",
		pickServerType: "Select a server type",
		noOffers: (os: string) => `No priced ${os} plans are currently available in this location.`,
		noArchitectureOffers: (os: string, architecture: string) =>
			`No priced ${os} plans for ${architecture} are currently available in your project.`,
		noArchitectureOffersHere: (os: string, architecture: string) =>
			`No priced ${os} plans for ${architecture} are currently available here. Try another location.`,
		quoteUnavailable: "This saved plan is no longer listed with a price in this location.",
		unavailable: "Currently unavailable",
		locationOption: (city: string, country: string, code: string) => `${city}, ${country} (${code})`,
		resources: "Resources",
		hardware: (cpu: number, memory: number, disk: number) => `${cpu} vCPU · ${memory} GB RAM · ${disk} GB disk`,
		architecture: "Architecture",
		allArchitectures: "All architectures",
		armArchitecture: "Arm64 (AArch64)",
		x86Architecture: "x86-64 (AMD64)",
		cpuType: "CPU type",
		dedicatedCpu: "Dedicated",
		sharedCpu: "Shared",
		hourly: "Hourly total",
		monthly: "Monthly cap",
		ratePair: (hour: string, month: string) => `${hour}/h · ${month}/mo`,
		quoteNote: (hour: string, month: string) =>
			`Includes tax and public IPv4 (${hour}/h · ${month}/mo). Traffic overages are not included.`,
		status: "Status",
		stateNew: "Not provisioned",
		stateProvisioning: "Provisioning",
		stateVerify: "Verifying SSH",
		stateReady: "Ready",
		stateDestroying: "Deleting",
		stateDestroyFailed: "Deletion not confirmed",
		stateDestroyed: "Deleted",
		stateError: "Needs attention",
		ip: "Public IPv4",
		serverId: "Server ID",
		cloudName: "Cloud server name",
		provision: "Provision VM",
		resumeProvision: "Resume provisioning",
		provisionHint:
			"Check price and availability in Hetzner Cloud first. Billing continues until the server is deleted.",
		verify: "Verify and connect",
		retryVerify: "Retry automatic verification",
		manual: "Verify manually",
		fingerprint: "Console fingerprint",
		fingerprintHint: "In the Hetzner Cloud console, copy the ED25519 fingerprint printed next to “Pi Roam”.",
		workFolder: "Working folder",
		workFolderHint: "Select this machine and folder when starting a session.",
		destroy: "Destroy VM",
		destroyHint: "Prefer Destroy VM. Pi Roam’s Delete can only attempt cleanup once.",
		retryDestroy: "Retry deletion",
		removeEntry: "Remove VM entry",
		removeEntryTitle: "Remove this VM entry?",
		removeEntryText: "The Hetzner VM is already deleted. This removes its entry from Pi Roam.",
		destroyTitle: "Destroy this VM?",
		destroyText: (name: string) =>
			`${name} and its disk will be permanently deleted in Hetzner Cloud. Files on the disk cannot be recovered. Once Hetzner confirms deletion, Pi Roam will remove this entry.`,
		apiToken: "API token",
		tokenSaved: "Saved in Pi’s vault",
		tokenMissing: "Not configured",
		newToken: "Replacement API token",
		tokenHint:
			"Create a read/write API token in your Hetzner project’s Security settings. Pi checks access before saving it and never displays it again.",
		tokenInvalid: "Enter a Hetzner Cloud API token.",
		replaceToken: "Replace token",
		saveToken: "Save token",
	},
});

export const Slug = str({ min: 1, max: 40, pattern: "^[a-z0-9][a-z0-9-]*$" });
export const Fingerprint = str({ pattern: "^SHA256:[A-Za-z0-9+/]{43}$" });
export const DEFAULT_IMAGE = "debian-13";
export const OS_IMAGES = [DEFAULT_IMAGE, "ubuntu-24.04"] as const;
export const OsImage = oneOf(...OS_IMAGES);
export type OsImage = Static<typeof OsImage>;
// Older VM records did not store an image and always used Debian 13.
export const Plan = obj({ location: Slug, serverType: Slug, image: opt(OsImage) });
export type Plan = Static<typeof Plan>;
export const VmView = obj({
	phase: oneOf("new", "provisioning", "verify", "ready", "destroying", "destroyed", "error"),
	serverId: int(),
	auto: opt(bool()),
	hardened: opt(bool()),
	ip: str(),
	cloudName: str(),
	detail: str(),
});
export type VmView = Static<typeof VmView>;

/** Provision also resumes an identified VM whose connection details were not yet available. */
export function canProvision(vm: VmView): boolean {
	return vm.phase === "new" || vm.phase === "provisioning" || vm.phase === "error";
}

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
