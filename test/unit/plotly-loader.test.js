const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { createPlotlyLoader } = require("../../lib/plotly-loader");

describe("lazy Plotly runtime", () => {
  it("shares a pending load and allows another attempt after rejection", async (t) => {
    const runtime = {};
    const importRuntime = t.mock.fn(async () => ({ default: runtime }));
    importRuntime.mock.mockImplementationOnce(async () => {
      throw new Error("load failed");
    });
    const load = createPlotlyLoader(importRuntime);
    const first = load();
    assert.equal(load(), first);
    await assert.rejects(
      first,
      (error) => error instanceof Error && error.message === "load failed",
    );
    assert.equal(await load(), runtime);
    assert.equal(importRuntime.mock.callCount(), 2);
  });
});
