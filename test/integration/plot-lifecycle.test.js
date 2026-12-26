const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const Explorer = require("../../lib/explorer");
const { ResponsivePlot } = Explorer;
const { ExplorerStore } = require("../../lib/explorer-store");

const theme = { text: "rgb(255, 255, 255)", grid: "rgb(80, 80, 80)" };
const figure = (value = 1) => ({ data: [{ x: [value], y: [2] }], layout: {} });

describe("explorer plot lifetime", () => {
  let plot;
  let runtime;

  beforeEach((t) => {
    t.mock.method(ResponsivePlot.prototype, "didMount", () => {});
    runtime = {
      Icons: { camera: {} },
      newPlot: t.mock.fn(
        (
          (value) => () =>
            value
        )(Promise.resolve()),
      ),
      react: t.mock.fn(
        (
          (value) => () =>
            value
        )(Promise.resolve()),
      ),
      purge: t.mock.fn(),
    };
    plot = new ResponsivePlot({ figure: figure() });
    plot.Plotly = runtime;
    plot.refs.container.on = t.mock.fn();
  });

  afterEach(() => plot?.destroy());

  it("contains a rejected render and keeps its root and anchor stable", async () => {
    const root = plot.element;
    const anchor = plot.refs.container;
    runtime.newPlot.mock.mockImplementation(
      (
        (value) => () =>
          value
      )(Promise.reject(new Error("cannot create canvas"))),
    );
    await plot.draw("newPlot", theme);
    etch.updateSync(plot);

    assert.equal(plot.error.message, "cannot create canvas");
    assert.equal(plot.element, root);
    assert.equal(plot.refs.container, anchor);
    assert.ok(plot.element.textContent.includes("Could not render this plot"));
  });

  it("serializes initialization and skips superseded draws that have not started", async () => {
    let finishFirst;
    runtime.newPlot.mock.mockImplementation(
      (
        (value) => () =>
          value
      )(new Promise((resolve) => (finishFirst = resolve))),
    );
    const first = plot.draw("newPlot", theme);
    await Promise.resolve();
    plot.props = { figure: figure(3) };
    const intermediate = plot.draw("react", theme);
    plot.props = { figure: figure(4) };
    const latest = plot.draw("react", theme);
    assert.equal(runtime.react.mock.callCount(), 0);
    finishFirst();
    await Promise.all([first, intermediate, latest]);

    assert.equal(runtime.react.mock.callCount(), 1);
    assert.deepEqual(runtime.react.mock.calls.at(-1).arguments[1][0].x, [4]);
    assert.equal(plot.refs.container.on.mock.callCount(), 1);
  });

  it("purges a slow plot after its view has already closed", async () => {
    let finish;
    const container = plot.refs.container;
    runtime.newPlot.mock.mockImplementation(
      (
        (value) => () =>
          value
      )(new Promise((resolve) => (finish = resolve))),
    );
    const pending = plot.draw("newPlot", theme);
    await Promise.resolve();
    plot.destroy();
    finish();
    await pending;

    assert.equal(runtime.purge.mock.callCount(), 2);
    assert.equal(container.on.mock.callCount(), 0);
  });

  it("does not run a queued plot action after the view closes", async (t) => {
    const action = t.mock.fn();
    const pending = plot.plotAction(action);
    plot.destroy();
    await pending;

    assert.equal(action.mock.callCount(), 0);
  });
});

describe("explorer figure reuse", () => {
  it("survives an already-queued patch after the view has closed", () => {
    const store = new ExplorerStore();
    store.setPayload({ kind: "list", columns: ["value"], rows: [[1]] });
    const component = new Explorer({ store });
    store.setExpression("pending patch");
    component.destroy();

    assert.doesNotThrow(() => etch.updateSync(component));
    assert.equal(store.activeGrid, null);
  });
  it("keeps missing and blank numeric cells as plot gaps rather than zeroes", () => {
    const store = new ExplorerStore();
    store.setPayload({
      kind: "dataframe",
      columns: ["value"],
      numeric_columns: ["value"],
      index: [0, 1, 2, 3],
      rows: [[null], [""], [" "], [2]],
    });
    store.setViewMode("line");
    const component = new Explorer({ store });
    try {
      assert.deepEqual(component.plot.props.figure.data[0].y, [null, null, null, 2]);
    } finally {
      component.destroy();
    }
  });

  it("keeps the figure when search highlights, selection, and expression text change", () => {
    const store = new ExplorerStore();
    store.setPayload({
      kind: "dataframe",
      columns: ["value"],
      numeric_columns: ["value"],
      index: [0, 1],
      rows: [[1], [2]],
    });
    store.setViewMode("line");
    const component = new Explorer({ store });
    try {
      const first = component.plot.props.figure;
      store.setSearchMatches([{ row: 0, column: 0 }], 0);
      etch.updateSync(component);
      assert.equal(component.plot.props.figure, first);
      store.setSelectedRow(1);
      etch.updateSync(component);
      assert.equal(component.plot.props.figure, first);
      store.setExpression("another_expression");
      etch.updateSync(component);
      assert.equal(component.plot.props.figure, first);

      store.setXColumn("value");
      etch.updateSync(component);
      assert.notEqual(component.plot.props.figure, first);
    } finally {
      component.destroy();
    }
  });
});
