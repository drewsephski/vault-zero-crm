import { beforeAll, describe, expect, it } from "bun:test";
import { verifyJwtHmac } from "eve/channels/auth";
import { ClientError } from "eve/client";
import { agentBridgeResponse } from "../lib/agent-bridge";

const SECRET = "test-secret-at-least-long-enough-to-be-a-secret";

const CONFIG = {
	algorithm: "HS256",
	audiences: ["crm-agent"],
	issuer: "crm-app",
	secret: SECRET,
} as const;

let mintBridgeToken: typeof import("../lib/agent-bridge").mintBridgeToken;

beforeAll(async () => {
	process.env.AGENT_BRIDGE_SECRET = SECRET;
	({ mintBridgeToken } = await import("../lib/agent-bridge"));
});

const rep = {
	id: "user_123",
	email: "lewis@trycomp.ai",
	name: "Lewis Carhart",
};

const organizationId = "org_test_workspace";

describe("mintBridgeToken", () => {
	it("mints a token eve accepts", async () => {
		const token = await mintBridgeToken(rep, {}, organizationId);
		const result = await verifyJwtHmac(token, CONFIG);

		expect(result.ok).toBe(true);
	});

	it("names the rep, so the agent knows a person is driving", async () => {
		const token = await mintBridgeToken(rep, {}, organizationId);
		const result = await verifyJwtHmac(token, CONFIG);

		expect(result.ok && result.sessionAuth.subject).toBe(rep.id);
		expect(result.ok && result.sessionAuth.attributes?.email).toBe(rep.email);
	});

	it("is rejected by a different secret", async () => {
		const token = await mintBridgeToken(rep, {}, organizationId);
		const result = await verifyJwtHmac(token, {
			...CONFIG,
			secret: "a-different-secret-entirely",
		});

		expect(result.ok).toBe(false);
	});

	it("is rejected by an agent expecting another audience", async () => {
		const token = await mintBridgeToken(rep, {}, organizationId);
		const result = await verifyJwtHmac(token, {
			...CONFIG,
			audiences: ["someone-elses-agent"],
		});

		expect(result.ok).toBe(false);
	});

	it("expires, so a token left in a tab stops working", async () => {
		const token = await mintBridgeToken(rep, {}, organizationId);
		const [, payload] = token.split(".");
		const claims = JSON.parse(
			Buffer.from(payload as string, "base64url").toString(),
		) as { exp: number; iat: number };

		const lifetime = claims.exp - claims.iat;
		expect(lifetime).toBeLessThanOrEqual(300);
		expect(lifetime).toBeGreaterThan(30);
	});

	it("carries the workspace on the token", async () => {
		const token = await mintBridgeToken(rep, {}, organizationId);
		const [, payload] = token.split(".");
		const claims = JSON.parse(
			Buffer.from(payload as string, "base64url").toString(),
		) as { organizationId: string };

		expect(claims.organizationId).toBe(organizationId);
	});

	it("refuses to mint without a secret", async () => {
		const secret = process.env.AGENT_BRIDGE_SECRET;
		process.env.AGENT_BRIDGE_SECRET = "";

		expect(mintBridgeToken(rep, {}, organizationId)).rejects.toThrow();

		process.env.AGENT_BRIDGE_SECRET = secret;
	});
});

describe("agent bridge responses", () => {
	it("reports a deployment readiness failure to Eve and preserves the support reference", async () => {
		const response = agentBridgeResponse(
			new Response("A server error has occurred", {
				status: 500,
				headers: {
					"x-vercel-error": "INTERNAL_FUNCTION_NOT_READY",
					"x-vercel-id": "request-123",
				},
			}),
		);
		const error = new ClientError(
			response.status,
			await response.text(),
			response.headers,
		);
		expect(error.status).toBe(503);
		expect(error.message).toContain(
			"research agent service is temporarily unavailable",
		);
		expect(error.headers["x-vercel-id"]).toBe("request-123");
	});

	it("passes through Eve errors and live streams", async () => {
		const denied = agentBridgeResponse(
			Response.json({ error: "Access denied" }, { status: 403 }),
		);
		expect(denied.status).toBe(403);
		expect(await denied.json()).toEqual({ error: "Access denied" });
		const stream = new ReadableStream<Uint8Array<ArrayBuffer>>();
		const response = agentBridgeResponse(
			new Response(stream, {
				headers: {
					"content-type": "text/event-stream",
					"x-eve-stream-tail-index": "7",
				},
			}),
		);
		expect(response.body).toBe(stream);
		expect(response.headers.get("x-eve-stream-tail-index")).toBe("7");
	});
});
