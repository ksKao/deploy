import { unzipSync } from "fflate";
import { stat, rm, rename } from "node:fs/promises";
import { join, sep } from "node:path";

const BASE_DOMAIN = process.env.BASE_DOMAIN ?? ""; // e.g. acme.dev
const DATA_DIR = process.env.DATA_DIR ?? "/data";
const UPLOAD_PAGE = join(import.meta.dir, "index.html");

const subdomainOf = (req: Request) => {
	const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(
		":",
	)[0];
	return host.endsWith("." + BASE_DOMAIN) ? host.slice(0, -(BASE_DOMAIN.length + 1)) : null;
};

async function deploy(req: Request): Promise<Response> {
	const form = await req.formData();
	const file = form.get("file");
	if (!(file instanceof File)) return new Response("file required", { status: 400 });

	const slug = (form.get("slug")?.toString() || crypto.randomUUID().slice(0, 6)).toLowerCase();
	if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(slug) || slug === "deploy")
		return new Response("invalid slug", { status: 400 });

	const buf = new Uint8Array(await file.arrayBuffer());
	const files: [string, Uint8Array][] = file.name.endsWith(".zip")
		? Object.entries(unzipSync(buf)).filter(
				([n]) => !n.endsWith("/") && !n.startsWith("__MACOSX/"),
			)
		: [["index.html", buf]];

	// Write to a temp dir, then swap, so visitors never see a half-deployed site
	const dir = join(DATA_DIR, slug);
	const tmp = `${dir}.tmp-${Date.now()}`;
	for (const [name, data] of files) {
		const dest = join(tmp, name);
		if (!dest.startsWith(tmp + sep)) continue; // blocks ../ in zip entries
		await Bun.write(dest, data);
	}
	await rm(dir, { recursive: true, force: true });
	await rename(tmp, dir);

	return Response.json({ url: `https://${slug}.${BASE_DOMAIN}`, files: files.length });
}

async function serve(slug: string, pathname: string): Promise<Response> {
	const root = join(DATA_DIR, slug);
	const p = decodeURIComponent(pathname);
	const candidates = p.endsWith("/")
		? [join(root, p, "index.html")]
		: [join(root, p), join(root, p + ".html"), join(root, p, "index.html")];

	for (const c of candidates) {
		if (!c.startsWith(root + sep)) continue; // path traversal guard
		if ((await stat(c).catch(() => null))?.isFile())
			return new Response(Bun.file(c), {
				headers: { "Cache-Control": "public, max-age=60" },
			});
	}
	return new Response("not found", { status: 404 });
}

Bun.serve({
	port: Number(process.env.PORT ?? 8080),
	maxRequestBodySize: 50 * 1024 * 1024,
	async fetch(req) {
		const slug = subdomainOf(req);
		const url = new URL(req.url);

		if (slug === "deploy") {
			if (req.method === "GET" && url.pathname === "/")
				return new Response(Bun.file(UPLOAD_PAGE));
			if (req.method === "POST" && url.pathname === "/api/deploy") return deploy(req);
			return new Response("not found", { status: 404 });
		}

		if (!slug || !/^[a-z0-9-]+$/.test(slug)) return new Response("not found", { status: 404 });
		return serve(slug, url.pathname);
	},
});
