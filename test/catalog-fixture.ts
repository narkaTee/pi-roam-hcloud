import { buildCatalog, type CloudImage, type CloudLocation, type CloudPricing, type CloudType } from "../catalog.ts";

export const locations: CloudLocation[] = [
	{ name: "fsn1", city: "Falkenstein", country: "DE" },
	{ name: "hel1", city: "Helsinki", country: "FI" },
];
const cx23 = {
	id: 1,
	name: "cx23",
	cores: 2,
	memory: 4,
	disk: 40,
	architecture: "x86",
	cpu_type: "shared",
};
export const types: CloudType[] = [
	{ ...cx23, locations: [{ name: "fsn1", available: true }] },
	{
		...cx23,
		id: 2,
		name: "cx33",
		cores: 4,
		memory: 8,
		disk: 80,
		locations: [{ name: "hel1", available: true }],
	},
	{
		...cx23,
		id: 3,
		name: "cax11",
		architecture: "arm",
		locations: [
			{ name: "fsn1", available: true },
			{ name: "hel1", available: false },
		],
	},
];
const rate = (location: string, hour: string, month: string) => ({
	location,
	price_hourly: { gross: hour },
	price_monthly: { gross: month },
});
export const pricing: CloudPricing = {
	currency: "EUR",
	server_types: [
		{ id: 1, prices: [rate("fsn1", "0.0064", "3.99")] },
		{ id: 2, prices: [rate("hel1", "0.011", "6.65")] },
		{ id: 3, prices: [rate("fsn1", "0.007", "4.20"), rate("hel1", "0.007", "4.20")] },
	],
	primary_ips: [
		{
			type: "ipv4",
			prices: [rate("fsn1", "0.001", "0.60"), rate("hel1", "0.002", "0.70")],
		},
	],
};
export const images: CloudImage[] = [
	{ name: "debian-13", architecture: "x86", status: "available" },
	{ name: "debian-13", architecture: "arm", status: "available" },
	{ name: "ubuntu-24.04", architecture: "x86", status: "available" },
	{ name: "ubuntu-24.04", architecture: "arm", status: "unavailable" },
	{ name: "other-os", architecture: "unknown", status: "available" },
];
export const catalog = buildCatalog(locations, types, pricing, images);
export function catalogResponse(url: URL): Response | undefined {
	switch (url.pathname) {
		case "/v1/locations":
			return Response.json({ locations });
		case "/v1/server_types":
			return Response.json({ server_types: types });
		case "/v1/pricing":
			return Response.json({ pricing });
		case "/v1/images":
			return Response.json({ images });
	}
}
