const { executeQuery } = require("../lib/kernel-query");
const { ExplorerStore } = require("../lib/explorer-store");
const { recordRequest, generationKernel, settle } = require("./request-fixture");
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
  it("releases a cancelled query without interrupting the shared kernel", async () => {
    const source = kernel();
    source.interrupt = jasmine.createSpy("interrupt");
    const controller = new AbortController();
    const query = executeQuery(source, "data", { signal: controller.signal });
    controller.abort();
    await expectAsync(query).toBeRejectedWith(jasmine.objectContaining({ name: "AbortError" }));
    expect(source.requests[0].disposed).toBe(true);
    expect(source.interrupt).not.toHaveBeenCalled();
  });
  it("releases only the cancelled handle when the provider ignores its signal", async () => {
    const source = kernel();
    const late = Promise.withResolvers();
    const dispose = jasmine.createSpy("dispose");
    source.request = (specification) =>
      specification.code === "held"
        ? { done: late.promise, dispose }
        : recordRequest(source, specification);
    const controller = new AbortController();
    const held = executeQuery(source, "held", { signal: controller.signal });
    const current = executeQuery(source, "current");
    controller.abort(new Error("Panel closed"));
    await expectAsync(held).toBeRejectedWithError("Explorer query cancelled");
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(source.requests[0].disposed).not.toBeTrue();
    late.reject(new Error("Late failure"));
    source.requests[0].finish({
      outputs: [{ output_type: "stream", name: "stdout", text: "42" }],
    });
    expect(await current).toBe(42);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  it("skips a query cancelled before submission", async () => {
    const source = kernel();
    const query = executeQuery(source, "old", { signal: AbortSignal.abort() });
    await expectAsync(query).toBeRejectedWith(jasmine.objectContaining({ name: "AbortError" }));
    expect(source.requests).toEqual([]);
  });
  it("disposes a superseded load before observing its replacement", async () => {
    const source = kernel();
    const store = new ExplorerStore();
    store.load(source, "old");
    store.loadExpression("new");
    expect(source.requests[0].disposed).toBe(true);
    store.reset();
    await settle();
  });
  it("empties pinned data and cancels its requests on a generation change", async () => {
    const source = kernel();
    const store = new ExplorerStore();
    store.load(source, "data");
    source.advanceGeneration();
    await settle();
    expect(store.kernel).toBeNull();
    expect(store.payload).toBeNull();
    expect(store.loading).toBe(false);
    expect(source.requests[0].disposed).toBe(true);
    store.reset();
  });
});
