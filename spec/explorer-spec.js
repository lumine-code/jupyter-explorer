const etch = require("@lumine-code/etch");
const Explorer = require("../lib/explorer");
const { ExplorerStore } = require("../lib/explorer-store");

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

  jasmine.itWithDocumentFocus(
    "returns focus to drill results only while navigation still owns it",
    async () => {
      jasmine.useRealClock();
      jasmine.attachToDOM(component.element);
      const focus = spyOn(component, "focusBody").and.callThrough();
      const other = document.createElement("button");
      jasmine.attachToDOM(other);
      body().focus();
      store.focusToken++;
      store.loading = true;
      await component.update();
      other.focus();
      store.loading = false;
      store.payload = { kind: "scalar", repr: "42" };
      await component.update();
      await window.waitForFrames(() => !component.focusFrame.pending);
      expect(document.activeElement).toBe(other);
      expect(focus).not.toHaveBeenCalled();

      body().focus();
      store.focusToken++;
      await component.update();
      await window.waitForFrames(() => !component.focusFrame.pending);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(body().querySelector(".explorer-scalar"));
    },
  );

  it("asks for an expression before anything is loaded", () => {
    flush(component);
    expect(body().textContent).toContain("No data loaded");
  });

  it("renders the toolbar and the expression editor", () => {
    flush(component);
    expect(component.element.querySelectorAll(".explorer-view-toggle .btn").length).toBe(4);
    const editorElement = component.element.querySelector("lumine-text-editor.explorer-expression");
    expect(editorElement).toBeTruthy();
    expect(lumine.textEditors.roleFor(editorElement.getModel())).toBe("input");
  });

  it("renders the canvas grid for a tabular payload", () => {
    store.setPayload(tabularPayload());
    flush(component);

    expect(component.element.querySelector(".canvas-grid-canvas")).toBeTruthy();
    expect(component.element.querySelector(".canvas-grid-overlay")).toBeTruthy();
    expect(component.element.querySelector(".explorer-canvas-wrap")).toBeTruthy();
  });

  it("adapts explorer search and selection state to the shared grid", () => {
    store.setPayload(tabularPayload());
    flush(component);
    const adapter = store.activeGrid;
    expect(adapter).toBeTruthy();
    expect(adapter.normalizedSelections()).toEqual([]);

    adapter.selectCells([
      { row: 0, column: 0 },
      { row: 2, column: 2 },
    ]);
    expect(adapter.normalizedSelections().length).toBe(2);
    expect(adapter.activeCell()).toEqual({ row: 2, column: 2 });

    store.setSearchMatches([{ row: 1, column: 1 }], 0);
    flush(component);
    expect(adapter.highlights).toEqual([{ row: 1, column: 1 }]);
    expect(adapter.currentHighlight).toEqual({ row: 1, column: 1 });
    expect(adapter.captureState().selections.length).toBe(2);

    adapter.startSelection({ zone: "body", row: 2, column: 2 });
    adapter.moveActiveSelection(-1, -1, true);
    expect(adapter.publicActiveCell()).toEqual({
      row: 1,
      column: 1,
      windowRow: 1,
    });
    expect(adapter.normalizedSelections()).toEqual([{ r0: 1, c0: 1, r1: 2, c1: 2 }]);

    adapter.selectColumnAt(1);
    expect(adapter.selectionMode).toBe("column");
    expect(adapter.normalizedSelections()).toEqual([{ r0: 0, c0: 1, r1: 2, c1: 1 }]);
  });

  it("falls back to the repr when the value is not tabular", () => {
    store.setPayload({ kind: "scalar", name: "x", repr: "42" });
    flush(component);

    expect(component.element.querySelector(".explorer-scalar").textContent).toContain("42");
  });

  it("switches to every view without losing the grid", () => {
    store.setPayload(tabularPayload());
    flush(component);

    for (const view of ["line", "scatter", "heatmap", "summary", "grid"]) {
      store.setViewMode(view);
      flush(component);

      // The grid stays mounted and is hidden, so switching back is cheap.
      const grid = component.element.querySelector(".explorer-grid-view");
      expect(grid).toBeTruthy();
      expect(grid.classList.contains("is-hidden")).toBe(view !== "grid");
    }
  });

  it("renders the summary table", () => {
    store.setPayload(tabularPayload());
    store.setViewMode("summary");
    flush(component);

    const table = component.element.querySelector(".explorer-alt-view .explorer-table");
    expect(table).toBeTruthy();
    expect(table.querySelectorAll("tbody tr").length).toBe(2);
  });

  it("renders the axis controls for a chart view", () => {
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);

    // These were function components under React; as tags they would render
    // nothing and take the whole patch down with them.
    const controls = component.element.querySelectorAll(".explorer-control");
    expect(controls.length).toBeGreaterThan(0);
    expect(component.element.querySelectorAll(".explorer-axis-select[role=combobox]").length).toBe(
      4,
    );
    expect(component.element.querySelector("select")).toBeNull();
  });

  it("focuses the plot surface on a left-button Plotly interaction", () => {
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);
    jasmine.attachToDOM(component.element);

    const plotSurface = component.element.querySelector(".explorer-plot");
    const plotly = component.element.querySelector(".explorer-plotly");
    plotly.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));

    expect(document.activeElement).toBe(plotSurface);
  });

  it("rethemes Plotly charts when the active theme changes", async () => {
    store.setPayload(tabularPayload());
    store.setViewMode("scatter");
    flush(component);
    jasmine.attachToDOM(component.element);
    const container = component.plot.refs.container;
    component.plot.Plotly = await require("../lib/plotly-loader").loadPlotly();
    component.plot._drawn = true;
    component.plot.themeSignature = JSON.stringify(Explorer.plotTheme(container));
    spyOn(component.plot, "draw");

    await lumine.themes.updateAppearance(() => {
      container.style.setProperty("--text-color", "rgb(12, 34, 56)");
    });
    await null;

    expect(component.plot.draw).toHaveBeenCalled();
    const [method, theme] = component.plot.draw.calls.mostRecent().args;
    expect(method).toBe("react");
    expect(theme.text).toBe("rgb(12, 34, 56)");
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

    expect(layout.font).toEqual({
      color: "rgb(10, 20, 30)",
      family: "Spec Sans",
      size: 13,
    });
    expect(layout.xaxis).toEqual(
      jasmine.objectContaining({ color: "rgb(10, 20, 30)", gridcolor: "rgb(70, 80, 90)" }),
    );
    expect(layout.scene.bgcolor).toBe("rgba(0,0,0,0)");
    expect(layout.scene.zaxis).toEqual(
      jasmine.objectContaining({ title: "z", zerolinecolor: "rgb(70, 80, 90)" }),
    );
  });

  it("reports a load failure in place of the data", () => {
    store.setError("boom");
    flush(component);

    expect(body().textContent).toContain("boom");
  });

  it("notes when the kernel capped the rows it returned", () => {
    store.setPayload({ ...tabularPayload(), truncated: true, total_rows: 999 });
    flush(component);

    expect(component.element.querySelector(".explorer-pager").textContent).toContain("of 999 rows");
  });
});
