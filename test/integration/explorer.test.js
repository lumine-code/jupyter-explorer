const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const etch = require("@lumine-code/etch");
const Explorer = require("../../lib/explorer");
const { ExplorerStore } = require("../../lib/explorer-store");

// The panel moved off React, where several of its pieces were function
// components. Etch calls a function tag with `new` and reads `.element` off the
// result, so a leftover function component renders `undefined` and the patch
// dies with "appendChild: parameter 1 is not of type 'Node'" — which only
// showed up on the chart views, because that is the only branch that rendered
// one. These specs walk every view for that reason.

const flush = (component) => etch.updateSync(component);

function tabularPayload() {
  return {
    kind: "dataframe",
    name: "df",
    columns: ["a", "b", "label"],
    numeric_columns: ["a", "b"],
    index: [0, 1, 2],
    rows: [
      [1, 10, "x"],
      [2, 20, "y"],
      [3, 30, "x"],
    ],
    navmeta: [{}, {}, {}],
    shape: [3, 3],
    total_rows: 3,
    truncated: false,
    summary: { stats: ["mean"], index: ["a", "b"], rows: [[2], [20]] },
  };
}

describe("data explorer", () => {
  let store;
  let component;

  beforeEach(() => {
    store = new ExplorerStore();
    component = new Explorer({ store: store });
  });

  afterEach(() => {
    component?.destroy();
    component = null;
  });

  const body = () => component.element.querySelector(".explorer-body");

  globalThis.itWithDocumentFocus(
    "returns focus to drill results only while navigation still owns it",
    async (t) => {
      globalThis.attachToDOM(component.element);
      const focus = t.mock.method(component, "focusBody");
      const other = document.createElement("button");
      globalThis.attachToDOM(other);
      body().focus();
      store.focusToken++;
      store.loading = true;
      await component.update();
      other.focus();
      store.loading = false;
      store.payload = { kind: "scalar", repr: "42" };
      await component.update();
      await window.waitForFrames(() => !component.focusFrame.pending);
      assert.equal(document.activeElement, other);
      assert.equal(focus.mock.callCount(), 0);

      body().focus();
      store.focusToken++;
      await component.update();
      await window.waitForFrames(() => !component.focusFrame.pending);
      assert.equal(focus.mock.callCount(), 1);
      assert.equal(document.activeElement, body().querySelector(".explorer-scalar"));
    },
  );

  it("asks for an expression before anything is loaded", () => {
    flush(component);
    assert.ok(body().textContent.includes("No data loaded"));
  });

  it("renders the toolbar and the expression editor", () => {
    flush(component);
    assert.equal(component.element.querySelectorAll(".explorer-view-toggle .btn").length, 4);
    const editorElement = component.element.querySelector("lumine-text-editor.explorer-expression");
    assert.ok(editorElement);
    assert.equal(lumine.textEditors.roleFor(editorElement.getModel()), "input");
  });

  it("renders the canvas grid for a tabular payload", () => {
    store.setPayload(tabularPayload());
    flush(component);

    assert.ok(component.element.querySelector(".canvas-grid-canvas"));
    assert.ok(component.element.querySelector(".canvas-grid-overlay"));
    assert.ok(component.element.querySelector(".explorer-canvas-wrap"));
  });

  it("adapts explorer search and selection state to the shared grid", () => {
    store.setPayload(tabularPayload());
    flush(component);
    const adapter = store.activeGrid;
    assert.ok(adapter);
    assert.deepEqual(adapter.normalizedSelections(), []);

    adapter.selectCells([
      { row: 0, column: 0 },
      { row: 2, column: 2 },
    ]);
    assert.equal(adapter.normalizedSelections().length, 2);
    assert.deepEqual(adapter.activeCell(), { row: 2, column: 2 });

    store.setSearchMatches([{ row: 1, column: 1 }], 0);
    flush(component);
    assert.deepEqual(adapter.highlights, [{ row: 1, column: 1 }]);
    assert.deepEqual(adapter.currentHighlight, { row: 1, column: 1 });
    assert.equal(adapter.captureState().selections.length, 2);

    adapter.startSelection({ zone: "body", row: 2, column: 2 });
    adapter.moveActiveSelection(-1, -1, true);
    assert.deepEqual(adapter.publicActiveCell(), {
      row: 1,
      column: 1,
      windowRow: 1,
    });
    assert.deepEqual(adapter.normalizedSelections(), [{ r0: 1, c0: 1, r1: 2, c1: 2 }]);

    adapter.selectColumnAt(1);
    assert.equal(adapter.selectionMode, "column");
    assert.deepEqual(adapter.normalizedSelections(), [{ r0: 0, c0: 1, r1: 2, c1: 1 }]);
  });

  it("falls back to the repr when the value is not tabular", () => {
    store.setPayload({ kind: "scalar", name: "x", repr: "42" });
    flush(component);

    assert.ok(component.element.querySelector(".explorer-scalar").textContent.includes("42"));
  });

  it("switches to every view without losing the grid", () => {
    store.setPayload(tabularPayload());
    flush(component);

    for (const view of ["line", "scatter", "heatmap", "summary", "grid"]) {
      store.setViewMode(view);
      flush(component);

      // The grid stays mounted and is hidden, so switching back is cheap.
      const grid = component.element.querySelector(".explorer-grid-view");
      assert.ok(grid);
      assert.equal(grid.classList.contains("is-hidden"), view !== "grid");
    }
  });

  it("renders the summary table", () => {
    store.setPayload(tabularPayload());
    store.setViewMode("summary");
    flush(component);

    const table = component.element.querySelector(".explorer-alt-view .explorer-table");
    assert.ok(table);
    assert.equal(table.querySelectorAll("tbody tr").length, 2);
  });

  it("renders the axis controls for a chart view", (t) => {
    const stylesheet = lumine.themes.requireStylesheet(
      path.join(__dirname, "../..", "styles", "main.css"),
    );
    t.after(() => stylesheet.dispose());
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);
    const pane = document.createElement("div");
    pane.className = "jupyter-explorer";
    pane.append(component.element);
    globalThis.attachToDOM(pane);

    // These were function components under React; as tags they would render
    // nothing and take the whole patch down with them.
    const controls = component.element.querySelectorAll(".explorer-control");
    assert.ok(controls.length > 0);
    assert.equal(
      component.element.querySelectorAll(".explorer-axis-select[role=combobox]").length,
      4,
    );
    assert.equal(component.element.querySelector("select"), null);
    const group = component.element.querySelector(".explorer-axis-group");
    assert.deepEqual(
      [...group.children].map((control) => getComputedStyle(control).marginLeft),
      ["0px", "-1px", "-1px"],
    );
  });

  it("focuses the plot surface on a left-button Plotly interaction", () => {
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);
    globalThis.attachToDOM(component.element);

    const plotSurface = component.element.querySelector(".explorer-plot");
    const plotly = component.element.querySelector(".explorer-plotly");
    plotly.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));

    assert.equal(document.activeElement, plotSurface);
  });

  it("only clears the chart selection on Escape inside this plot", async (t) => {
    t.mock.method(Explorer.ResponsivePlot.prototype, "tryDraw", () => {});
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);
    globalThis.attachToDOM(component.element);
    const surface = component.element.querySelector(".explorer-plot");
    const outside = document.createElement("input");
    globalThis.attachToDOM(outside);
    const restyle = t.mock.fn();
    component.plot.Plotly = { restyle, purge() {} };
    const escape = (target, options) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, ...options }),
      );
    escape(outside);
    escape(surface, { repeat: true });
    escape(surface, { isComposing: true });
    await globalThis.flushMicrotasks();
    assert.equal(restyle.mock.callCount(), 0);
    escape(surface);
    await globalThis.flushMicrotasks();
    assert.equal(restyle.mock.callCount(), 1);
  });

  it("rethemes Plotly charts when the active theme changes", async (t) => {
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);
    globalThis.attachToDOM(component.element);
    const container = component.plot.refs.container;
    component.plot.Plotly = await require("../../lib/plotly-loader").loadPlotly();
    component.plot._drawn = true;
    component.plot.themeSignature = JSON.stringify(Explorer.plotTheme(container));
    t.mock.method(component.plot, "draw", () => {});

    await lumine.themes.updateAppearance(() => {
      container.style.setProperty("--text-color", "rgb(12, 34, 56)");
    });
    await null;

    assert.ok(component.plot.draw.mock.callCount() > 0);
    const [method, theme] = component.plot.draw.mock.calls.at(-1).arguments;
    assert.equal(method, "react");
    assert.equal(theme.text, "rgb(12, 34, 56)");
  });

  it("derives 2D and WebGL plot chrome from the active theme", () => {
    const layout = Explorer.themedPlotLayout(
      { xaxis: { title: "x" }, scene: { zaxis: { title: "z" } } },
      {
        text: "rgb(10, 20, 30)",
        grid: "rgb(70, 80, 90)",
        fontFamily: "Spec Sans",
        fontSize: 13,
      },
      true,
    );

    assert.deepEqual(layout.font, {
      color: "rgb(10, 20, 30)",
      family: "Spec Sans",
      size: 13,
    });
    assert.partialDeepStrictEqual(layout.xaxis, {
      color: "rgb(10, 20, 30)",
      gridcolor: "rgb(70, 80, 90)",
    });
    assert.equal(layout.scene.bgcolor, "rgba(0,0,0,0)");
    assert.partialDeepStrictEqual(layout.scene.zaxis, {
      title: "z",
      zerolinecolor: "rgb(70, 80, 90)",
    });
  });

  it("reports a load failure in place of the data", () => {
    store.setError("boom");
    flush(component);

    assert.ok(body().textContent.includes("boom"));
  });

  it("notes when the kernel capped the rows it returned", () => {
    store.setPayload({ ...tabularPayload(), truncated: true, total_rows: 999 });
    flush(component);

    assert.ok(
      component.element.querySelector(".explorer-pager").textContent.includes("of 999 rows"),
    );
  });
});
