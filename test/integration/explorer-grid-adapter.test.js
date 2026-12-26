const { describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { ExplorerCanvasGrid, gridOptions } = require("../../lib/explorer-grid");
const ExplorerSearchAdapter = require("../../lib/explorer-search");

function payload(overrides = {}) {
  return {
    columns: ["name", "value"],
    index: ["first", "second"],
    rows: [
      ["a", 1],
      ["b", 2],
    ],
    ...overrides,
  };
}

function props(overrides = {}) {
  const value = payload();
  return {
    payload: value,
    navMeta: [{ expandable: true }, {}],
    searchMatches: [],
    searchCurrentIndex: -1,
    selectedRow: null,
    ...overrides,
  };
}

describe("Explorer CanvasGrid adapter", () => {
  let grid;

  afterEach(() => {
    grid?.destroy();
    grid = null;
  });

  it("reveals its actual scrollport for a visible navigation target and retires the subscription", (t) => {
    const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
    grid = new ExplorerCanvasGrid(props());
    grid.moveActiveSelectionTo(0, 0);
    assert.deepEqual(
      reveal.mock.calls.map((call) => call.arguments),
      [[grid.scrollElement]],
    );
    const element = grid.scrollElement;
    grid.destroy();
    reveal.mock.resetCalls();
    grid.navigate(1, 0);
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(element.isConnected, false);
  });

  for (const paged of [false, true]) {
    it(`signals expandable Enter drill-down once through the current ${paged ? "paged" : "in-memory"} callback`, async (t) => {
      const firstDrill = t.mock.fn();
      const nextDrill = t.mock.fn();
      const record = { 0: "a", 1: 1, _explorer: { navigation: { expandable: true } } };
      grid = new ExplorerCanvasGrid(
        props({
          payload: payload({ paged, row_count: 1 }),
          fetchRows: async () => [record],
          onDrill: firstDrill,
        }),
      );
      globalThis.attachToDOM(grid.element);
      grid.moveActiveSelectionTo(0, 0);
      await grid.update({ ...grid.props, onDrill: nextDrill });
      const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
      const confirm = t.mock.method(grid, "confirmActiveCell");
      const before = grid.getScrollState();
      const captured = grid.captureState();
      lumine.commands.dispatch(grid.element, "core:confirm");
      await confirm.mock.calls.at(-1).result;
      assert.equal(firstDrill.mock.callCount(), 0);
      assert.deepEqual(
        nextDrill.mock.calls.map((call) => call.arguments),
        [[0, captured]],
      );
      assert.deepEqual(
        reveal.mock.calls.map((call) => call.arguments),
        [[grid.scrollElement]],
      );
      assert.deepEqual(grid.getScrollState(), before);
    });
  }

  for (const reason of ["non-expandable", "no drill callback"]) {
    it(`keeps ${reason} confirmation outside navigation activity`, async (t) => {
      const onDrill = t.mock.fn();
      grid = new ExplorerCanvasGrid(
        props({
          navMeta: [{ expandable: reason !== "non-expandable" }],
          onDrill: reason === "no drill callback" ? undefined : onDrill,
        }),
      );
      globalThis.attachToDOM(grid.element);
      grid.moveActiveSelectionTo(0, 0);
      const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
      const confirm = t.mock.method(grid, "confirmActiveCell");
      lumine.commands.dispatch(grid.element, "core:confirm");
      await confirm.mock.calls.at(-1).result;
      assert.equal(onDrill.mock.callCount(), 0);
      assert.equal(reveal.mock.callCount(), 0);
    });
  }

  it("maps an explorer payload without copying its row array", () => {
    const input = props();
    const options = gridOptions(input);

    assert.deepEqual(options.columns, [
      { key: 0, label: "name" },
      { key: 1, label: "value" },
    ]);
    assert.equal(options.rows, input.payload.rows);
    assert.equal(options.copyRows, false);
    assert.equal(options.formatRowHeader({ windowRow: 1 }), "second");
  });

  it("is the shared grid element rather than an Etch host around one", () => {
    grid = new ExplorerCanvasGrid(props());

    assert.equal(grid.element.classList.contains("explorer-canvas-wrap"), true);
    assert.equal(grid.element.querySelectorAll("canvas").length, 2);
    assert.equal(grid.element.querySelector(".explorer-canvas-host"), null);
    assert.equal(grid.windowRows, grid.props.payload.rows);
  });

  it("uses canonical CanvasGrid cells and state for selection, search, and drill-down", (t) => {
    const onDrill = t.mock.fn();
    const onRestored = t.mock.fn();
    const restoreState = {
      selection: { r0: 1, c0: 1, r1: 1, c1: 1 },
      selections: [{ r0: 1, c0: 1, r1: 1, c1: 1 }],
      selectionMode: "cell",
      active: { row: 1, column: 1 },
      scrollTop: 12,
      scrollLeft: 8,
    };
    grid = new ExplorerCanvasGrid(props({ onDrill, onRestored, restoreState }));

    assert.equal(onRestored.mock.callCount(), 1);
    assert.deepEqual(grid.activeCell(), { row: 1, column: 1 });
    assert.partialDeepStrictEqual(grid.captureState(), {
      selection: restoreState.selection,
      selections: restoreState.selections,
      selectionMode: "cell",
      active: { row: 1, column: 1 },
    });

    grid.options.onConfirm({ windowRow: 0 });
    const [row, state] = onDrill.mock.calls.at(-1).arguments;
    assert.ok(row === 0);
    assert.equal(state.selectionMode, "cell");
    assert.deepEqual(state.active, { row: 1, column: 1 });
  });

  it("updates payload callbacks and decorations through one lifecycle", async (t) => {
    const clearSelected = t.mock.fn();
    const nextClearSelected = t.mock.fn();
    const firstPayload = payload();
    const nextPayload = payload({ rows: [["c", 3]], index: ["third"] });
    grid = new ExplorerCanvasGrid(
      props({ payload: firstPayload, selectedRow: 0, onClearSelected: clearSelected }),
    );

    await grid.update(
      props({
        payload: nextPayload,
        selectedRow: 0,
        onClearSelected: nextClearSelected,
        searchMatches: [{ row: 0, column: 1 }],
        searchCurrentIndex: 0,
      }),
    );
    grid.startSelection({ zone: "body", row: 0, column: 0 });

    assert.equal(grid.windowRows, nextPayload.rows);
    assert.deepEqual(grid.highlights, [{ row: 0, column: 1 }]);
    assert.deepEqual(grid.currentHighlight, { row: 0, column: 1 });
    assert.equal(clearSelected.mock.callCount(), 0);
    assert.equal(nextClearSelected.mock.callCount(), 1);
  });

  it("keeps the search seam on canonical row and column coordinates", () => {
    const value = payload();
    grid = new ExplorerCanvasGrid(props({ payload: value }));
    const store = {
      payload: value,
      activeGrid: grid,
      setSearchMatches(matches, currentIndex) {
        this.searchMatches = matches;
        this.searchCurrentIndex = currentIndex;
      },
    };
    const search = new ExplorerSearchAdapter(store);

    search.search({
      findPattern: "2",
      getFindPatternRegex: () => /2/,
    });
    assert.deepEqual(search.matches, [{ row: 1, column: 1 }]);

    search.selectNext();
    assert.deepEqual(grid.activeCell(), { row: 1, column: 1 });
    assert.equal(search.hasSelectionMatchingResult(), true);
    assert.equal(search.getSelectedText(), "2");
    assert.equal(search.getWrapIconHost(), grid.element);

    search.destroy();
  });

  it("clears its owner reference and tears down idempotently", async (t) => {
    const onDestroy = t.mock.fn();
    grid = new ExplorerCanvasGrid(props({ onDestroy }));
    const element = grid.element;
    globalThis.attachToDOM(element);

    await grid.destroy();
    await assert.doesNotReject(grid.destroy());

    assert.equal(onDestroy.mock.callCount(), 1);
    assert.ok(onDestroy.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [grid])));
    assert.equal(grid.destroyed, true);
    assert.equal(element.isConnected, false);
  });
});
