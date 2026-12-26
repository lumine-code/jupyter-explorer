const { describe, beforeEach, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const theme = { text: "rgb(255, 255, 255)", grid: "rgb(80, 80, 80)" };
const figure = (value) => ({ data: [{ x: [value], y: [2] }], layout: {} });

describe("lazy Plotly runtime", () => {
  let loader;

  beforeEach(() => {
    loader = require("../../lib/plotly-loader");
  });

  it("shares concurrent native imports with the existing CommonJS library identity", async () => {
    const [first, second] = await Promise.all([loader.loadPlotly(), loader.loadPlotly()]);
    assert.equal(first, second);
    assert.equal(first, require("plotly.js-dist"));
    assert.equal(typeof first.newPlot, "function");
    assert.equal(typeof first.react, "function");
  });

  it("shares a pending load and allows another attempt after rejection", async (t) => {
    const runtime = {};
    const importRuntime = t.mock.fn(
      (
        (values) => () =>
          values.shift()
      )([Promise.reject(new Error("load failed")), Promise.resolve({ default: runtime })]),
    );
    const load = loader.createPlotlyLoader(importRuntime);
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

describe("plots awaiting their runtime", () => {
  let plot;
  let loader;
  let runtime;
  let finishImport;

  beforeEach((t) => {
    const { ResponsivePlot } = require("../../lib/explorer");
    loader = require("../../lib/plotly-loader");
    t.mock.method(ResponsivePlot.prototype, "didMount", () => {});
    runtime = {
      Icons: { camera: {} },
      newPlot: t.mock.fn(async () => {}),
      react: t.mock.fn(async () => {}),
      purge: t.mock.fn(),
    };
    t.mock.method(
      loader,
      "loadPlotly",
      (
        (value) => () =>
          value
      )(new Promise((resolve) => (finishImport = resolve))),
    );
    plot = new ResponsivePlot({ figure: figure(1) });
    plot.refs.container.on = t.mock.fn();
  });

  afterEach(() => plot?.destroy());

  it("leaves a hidden plot mounted without importing the rendering library", () => {
    assert.equal(plot.tryDraw(), undefined);
    assert.equal(plot.element.isConnected, false);
    assert.equal(loader.loadPlotly.mock.callCount(), 0);
  });

  it("does not draw or retain the runtime if the view closes during its import", async () => {
    const root = plot.element;
    const pending = plot.draw("newPlot", theme);
    await Promise.resolve();
    assert.equal(loader.loadPlotly.mock.callCount(), 1);
    plot.destroy();
    finishImport(runtime);
    await pending;
    assert.equal(plot.Plotly, undefined);
    assert.equal(runtime.newPlot.mock.callCount(), 0);
    assert.equal(runtime.purge.mock.callCount(), 0);
    assert.equal(root.isConnected, false);
  });

  it("renders the newest figure when data changes during the first import", async () => {
    const oldDraw = plot.draw("newPlot", theme);
    await Promise.resolve();
    plot.props = { figure: figure(3) };
    const newDraw = plot.draw("react", theme);
    finishImport(runtime);
    await Promise.all([oldDraw, newDraw]);
    assert.equal(runtime.newPlot.mock.callCount(), 1);
    assert.deepEqual(runtime.newPlot.mock.calls.at(-1).arguments[1][0].x, [3]);
    assert.equal(runtime.react.mock.callCount(), 0);
  });

  it("contains import errors and retries with the next requested figure", async () => {
    loader.loadPlotly.mock.mockImplementation(
      (
        (values) => () =>
          values.shift()
      )([Promise.reject(new Error("runtime unavailable")), Promise.resolve(runtime)]),
    );
    await plot.draw("newPlot", theme);
    assert.equal(plot.error.message, "runtime unavailable");
    assert.equal(runtime.newPlot.mock.callCount(), 0);
    plot.props = { figure: figure(4) };
    plot.error = null;
    await plot.draw("newPlot", theme);
    assert.deepEqual(runtime.newPlot.mock.calls.at(-1).arguments[1][0].x, [4]);
  });
});
