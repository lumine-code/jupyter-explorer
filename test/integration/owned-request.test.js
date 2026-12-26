const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { executeQuery } = require("../../lib/kernel-query");
const { ExplorerStore } = require("../../lib/explorer-store");
const { recordRequest, generationKernel, settle } = require("../helpers/request-fixture");
function kernel() {
  return generationKernel({
    language: "python",
    requests: [],
    request(specification) {
      return recordRequest(this, specification);
    },
  });
}
describe("owned explorer requests", () => {
  it("releases a cancelled query without interrupting the shared kernel", async (t) => {
    const source = kernel();
    source.interrupt = t.mock.fn();
    const controller = new AbortController();
    const query = executeQuery(source, "data", { signal: controller.signal });
    controller.abort();
    await assert.rejects(query, { name: "AbortError" });
    assert.equal(source.requests[0].disposed, true);
    assert.equal(source.interrupt.mock.callCount(), 0);
  });
  it("releases only the cancelled handle when the provider ignores its signal", async (t) => {
    const source = kernel();
    const late = Promise.withResolvers();
    const dispose = t.mock.fn();
    source.request = (specification) =>
      specification.code === "held"
        ? { done: late.promise, dispose }
        : recordRequest(source, specification);
    const controller = new AbortController();
    const held = executeQuery(source, "held", { signal: controller.signal });
    const current = executeQuery(source, "current");
    controller.abort(new Error("Panel closed"));
    await assert.rejects(
      held,
      (error) => error instanceof Error && error.message === "Explorer query cancelled",
    );
    assert.equal(dispose.mock.callCount(), 1);
    assert.notEqual(source.requests[0].disposed, true);
    late.reject(new Error("Late failure"));
    source.requests[0].finish({
      outputs: [{ output_type: "stream", name: "stdout", text: "42" }],
    });
    assert.equal(await current, 42);
    assert.equal(dispose.mock.callCount(), 1);
  });
  it("skips a query cancelled before submission", async () => {
    const source = kernel();
    const query = executeQuery(source, "old", { signal: AbortSignal.abort() });
    await assert.rejects(query, { name: "AbortError" });
    assert.deepEqual(source.requests, []);
  });
  it("disposes a superseded load before observing its replacement", async () => {
    const source = kernel();
    const store = new ExplorerStore();
    store.load(source, "old");
    store.loadExpression("new");
    assert.equal(source.requests[0].disposed, true);
    store.reset();
    await settle();
  });
  it("empties pinned data and cancels its requests on a generation change", async () => {
    const source = kernel();
    const store = new ExplorerStore();
    store.load(source, "data");
    source.advanceGeneration();
    await settle();
    assert.equal(store.kernel, null);
    assert.equal(store.payload, null);
    assert.equal(store.loading, false);
    assert.equal(source.requests[0].disposed, true);
    store.reset();
  });
});
