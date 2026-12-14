import test from "node:test";
import assert from "node:assert/strict";
import { readTapNowSnapshot } from "../utils/tapnow-api";

const endpoint = "https://app.tapnow.ai/api/canvas/v1/canvases/c1?with_nodes=true&with_connections=true";
const relationsEndpoint = "https://app.tapnow.ai/api/canvas/v1/canvases/c1/nodes?limit=1000&include_relations=true";
const canvas = { data: { canvas: { nodes: [{ id: "focused" }, { id: "upstream" }], connections: [{ id: "edge-1", source: "upstream", target: "focused" }] } } };
const relations = { data: { relations: { focused: { incoming: ["upstream"], outgoing: [] }, upstream: { incoming: [], outgoing: ["focused"] } } } };

function response(value: unknown, status = 200) {
  return new Response(typeof value === "string" ? value : JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("snapshot request sends the page bearer token and keeps relations", async () => {
  const calls: Request[] = [];
  const result = await readTapNowSnapshot(endpoint, relationsEndpoint, "fixture-token", async (input, init) => {
    calls.push(new Request(input, init));
    return response(input === endpoint ? canvas : relations);
  }, endpoint, relationsEndpoint, "fixture-token");
  assert.equal(calls[0].headers.get("authorization"), "Bearer fixture-token");
  assert.equal(calls[1].headers.get("authorization"), "Bearer fixture-token");
  assert.equal(result.snapshot.nodes.length, 2);
  assert.equal(result.snapshot.connections.length, 1);
  assert.deepEqual(result.snapshot.relations?.focused.incoming, ["upstream"]);
  assert.equal(result.relationsError, "");
});

test("401, 403, 404 and invalid JSON fail snapshot without pretending it is complete", async () => {
  for (const status of [401, 403, 404]) {
    await assert.rejects(
      readTapNowSnapshot(endpoint, relationsEndpoint, "token", async () => response({ error: "denied" }, status)),
      new RegExp(`HTTP ${status}`)
    );
  }
  await assert.rejects(
    readTapNowSnapshot(endpoint, relationsEndpoint, "token", async () => response("not-json")),
    /无效 JSON/
  );
});

test("relation failures preserve the authoritative snapshot and expose the partial failure", async () => {
  const result = await readTapNowSnapshot(endpoint, relationsEndpoint, "token", async input =>
    input === endpoint ? response(canvas) : response("broken-json"));
  assert.equal(result.snapshot.nodes.length, 2);
  assert.equal(result.snapshot.connections.length, 1);
  assert.equal(result.snapshot.relations, undefined);
  assert.match(result.relationsError, /无效 JSON/);
});
