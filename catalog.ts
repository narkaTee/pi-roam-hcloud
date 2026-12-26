import type { Catalog, Offer } from "./catalog-contract.ts";
import { OS_IMAGES, type OsImage } from "./contract.ts";

type Price = { gross: string };
type Rate = { location: string; price_hourly: Price; price_monthly: Price };
type TypeLocation = {
	name: string;
	available: boolean;
	deprecation?: { unavailable_after?: string } | null;
};
export type CloudType = {
	id: number;
	name: string;
	cores: number;
	memory: number;
	disk: number;
	architecture: string;
	cpu_type: string;
	locations?: TypeLocation[];
};
export type CloudLocation = { name: string; city: string; country: string };
export type CloudImage = { name: string; architecture: string; status: string };
export type CloudPricing = {
	currency: string;
	server_types: { id: number; prices: Rate[] }[];
	primary_ips: { type: string; prices: Rate[] }[];
};

const DECIMAL = /^\d{1,12}(\.\d{1,18})?$/;

/** Preserve the API's decimal precision when combining server and Primary IPv4 charges. */
export function addDecimal(a: string, b: string): string {
	const [ai, af = ""] = a.split(".");
	const [bi, bf = ""] = b.split(".");
	const scale = Math.max(af.length, bf.length);
	const total = (BigInt(ai + af.padEnd(scale, "0")) + BigInt(bi + bf.padEnd(scale, "0")))
		.toString()
		.padStart(scale + 1, "0");
	if (scale === 0) return total;
	const fraction = total.slice(-scale).replace(/0+$/, "");
	return total.slice(0, -scale) + (fraction ? `.${fraction}` : "");
}

function rateOf(rate: Rate | undefined) {
	const hourly = rate?.price_hourly?.gross;
	const monthly = rate?.price_monthly?.gross;
	return hourly && monthly && DECIMAL.test(hourly) && DECIMAL.test(monthly) ? { hourly, monthly } : undefined;
}

export function buildCatalog(
	locations: CloudLocation[],
	types: CloudType[],
	pricing: CloudPricing,
	images: CloudImage[],
): Catalog {
	const locationIds = new Set(locations.map((location) => location.name));
	const supported = new Map<string, OsImage[]>();
	for (const image of OS_IMAGES) {
		for (const row of images) {
			if (row.status !== "available" || row.name !== image) continue;
			const compatible = supported.get(row.architecture) ?? [];
			if (!compatible.includes(image)) compatible.push(image);
			supported.set(row.architecture, compatible);
		}
	}
	const ipv4Prices = pricing.primary_ips.find((item) => item.type === "ipv4")?.prices ?? [];
	const typePrices = new Map(pricing.server_types.map((entry) => [entry.id, entry.prices]));
	const offers: Offer[] = [];
	for (const type of types) {
		const compatible = supported.get(type.architecture);
		if (!compatible) continue;
		for (const location of type.locations ?? []) {
			if (!locationIds.has(location.name)) continue;
			const server = rateOf(typePrices.get(type.id)?.find((rate) => rate.location === location.name));
			const ipv4 = rateOf(ipv4Prices.find((rate) => rate.location === location.name));
			// A missing component is not a zero-cost quote.
			if (!server || !ipv4) continue;
			const withdrawn = location.deprecation?.unavailable_after;
			offers.push({
				location: location.name,
				serverType: type.name,
				architecture: type.architecture,
				images: compatible,
				cpuType: type.cpu_type,
				cores: type.cores,
				memory: type.memory,
				disk: type.disk,
				available: location.available && !(withdrawn && Date.parse(withdrawn) <= Date.now()),
				server,
				ipv4,
				total: {
					hourly: addDecimal(server.hourly, ipv4.hourly),
					monthly: addDecimal(server.monthly, ipv4.monthly),
				},
			});
		}
	}
	return {
		currency: pricing.currency,
		locations: locations
			.map(({ name, city, country }) => ({ name, city, country }))
			.sort((a, b) => a.city.localeCompare(b.city)),
		offers: offers.sort(
			(a, b) => Number(a.total.hourly) - Number(b.total.hourly) || a.serverType.localeCompare(b.serverType),
		),
	};
}
