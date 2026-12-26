const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");

describe("Explorer native axis controls", () => {
  let Explorer, ExplorerStore, etch, component, store;
  beforeEach(async (t) => {
    for (const method of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    const pack = await lumine.packages.activatePackage("jupyter-explorer");
    Explorer = require(path.join(pack.path, "lib/explorer"));
    ExplorerStore = require(path.join(pack.path, "lib/explorer-store")).ExplorerStore;
    etch = require(path.join(pack.path, "node_modules/@lumine-code/etch"));
    // Preserve the actual component, refs, controls and stretch implementation;
    // only the external Plotly renderer is held at its public engine boundary.
    t.mock.method(Explorer.ResponsivePlot.prototype, "didMount", () => {});
    store = new ExplorerStore();
    store.setPayload({
      kind: "dataframe",
      columns: ["x", "y", "z"],
      numeric_columns: ["x", "y", "z"],
      index: [0, 1],
      rows: [
        [0, 2, 3],
        [10, 12, 13],
      ],
      navmeta: [{}, {}],
    });
    store.setXColumn("x");
    store.setYColumn("y");
    store.setViewMode("scatter");
    component = new Explorer({ store });
    globalThis.attachToDOM(component.element);
    etch.updateSync(component);
  });
  afterEach(async () => {
    await component?.destroy();
    store?.reset();
    await lumine.packages.deactivatePackage("jupyter-explorer");
  });
  it("routes visible stretch and compress buttons to the current 2D and replacement 3D plot", async (t) => {
    for (const threeD of [false, true]) {
      if (threeD) {
        store.setZColumn("z");
        etch.updateSync(component);
      }
      const plot = component.refs.plot ?? component.plot;
      assert.ok(plot);
      if (!plot) continue;
      const layout = {
        xaxis: { range: [0, 10] },
        yaxis: { range: [2, 12] },
        zaxis: { range: [3, 13] },
      };
      plot.refs.container._fullLayout = threeD ? { scene: layout } : layout;
      const relayout = t.mock.fn(async () => {});
      plot.Plotly = { relayout, purge() {} };
      const axes = threeD
        ? [
            ["X", "xaxis", [1, 9]],
            ["Y", "yaxis", [3, 11]],
            ["Z", "zaxis", [4, 12]],
          ]
        : [
            ["X", "xaxis", [1, 9]],
            ["Y", "yaxis", [3, 11]],
          ];
      for (const [label, axis, range] of axes) {
        component.element.querySelector(`[title="Stretch ${label} axis"]`).click();
        await Promise.resolve();
        assert.ok(
          ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
            relayout.mock.calls,
            [
              plot.refs.container,
              {
                [threeD ? `scene.${axis}.range` : `${axis}.range`]: range,
              },
            ],
          ),
        );
      }
      component.element.querySelector('[title="Compress X axis"]').click();
      await Promise.resolve();
      assert.ok(
        ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
          relayout.mock.calls,
          [
            plot.refs.container,
            {
              [threeD ? "scene.xaxis.range" : "xaxis.range"]: [-1.25, 11.25],
            },
          ],
        ),
      );
    }
  });
});
