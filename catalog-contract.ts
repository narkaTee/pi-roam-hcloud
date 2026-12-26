import { arr, bool, int, method, num, obj, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { OsImage, Slug } from "./contract.ts";
import { hcloud } from "./plugin.ts";

const Decimal = str({ pattern: "^[0-9]+(\\.[0-9]+)?$", max: 32 });
const Rates = obj({ hourly: Decimal, monthly: Decimal });
export const Offer = obj({
	location: Slug,
	serverType: Slug,
	architecture: str(),
	images: arr(OsImage),
	cpuType: str(),
	cores: int({ min: 1 }),
	memory: num({ min: 0.1 }),
	disk: int({ min: 1 }),
	available: bool(),
	server: Rates,
	ipv4: Rates,
	total: Rates,
});
export type Offer = Static<typeof Offer>;
export const Location = obj({ name: Slug, city: str(), country: str() });
export type Location = Static<typeof Location>;
export const Catalog = obj({
	currency: str({ pattern: "^[A-Z]{3}$" }),
	locations: arr(Location),
	offers: arr(Offer),
});
export type Catalog = Static<typeof Catalog>;

/** Only the Pi owner can ask the server to query project-specific pricing. No credential reaches a facet. */
export const CatalogQuery = hcloud.remote("catalog", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { load: method(undefined, Catalog) },
});
