import { afterEach, describe, expect, it, vi } from "vitest";
import { Sandbox, SandboxError } from "../src/index.js";

function mockFetch(respond: () => Response) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => respond());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("TypeScript SDK", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the API key and the session template when writing a file", async () => {
    const fetchMock = mockFetch(() => Response.json({ bytesWritten: 2 }));
    const session = new Sandbox({ baseUrl: "http://host/", apiKey: "k" }).session("s1", {
      template: "python",
    });

    await session.writeFile("a.py", "hi", { mode: 0o755 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://host/exec/s1/write");
    expect(new Headers(init!.headers).get("authorization")).toBe("Bearer k");
    expect(JSON.parse(init!.body as string)).toEqual({
      path: "a.py",
      content: "hi",
      mode: 0o755,
      template: "python",
    });
  });

  it("generates unique session IDs the server accepts", () => {
    const sandbox = new Sandbox();
    const [a, b] = [sandbox.create().id, sandbox.create().id];
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(a).not.toBe(b);
  });

  it("parses streamed chunks", async () => {
    mockFetch(() => new Response('{"type":"stream","data":"x"}\n{"type":"result","exitCode":0}'));
    const chunks = [];
    for await (const chunk of new Sandbox().create().execStream("ls")) chunks.push(chunk);
    expect(chunks).toEqual([
      { type: "stream", data: "x" },
      { type: "result", exitCode: 0 },
    ]);
  });

  it("throws SandboxError with the server's message and status", async () => {
    mockFetch(() => Response.json({ error: "Invalid API key" }, { status: 401 }));
    const error = await new Sandbox().create().exec("ls").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SandboxError);
    expect(error).toMatchObject({ statusCode: 401, message: "Invalid API key" });
  });
});
